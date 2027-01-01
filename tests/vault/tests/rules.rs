//! Every action, every limit and every refusal, one at a time. Each refusal
//! asserts its exact error, and that no money moved and no term changed.

#![allow(deprecated)] // the runtime still uses the old NotEnoughAccountKeys name

use koala_vault_tests::*;
use solana_account::Account;
use solana_instruction::{error::InstructionError, Instruction};
use solana_transaction_error::TransactionError;

/// Sends something that must fail, then proves the vault is untouched.
#[track_caller]
fn refused(w: &mut World, v: &Vault, ix: Instruction, signers: &[&Keypair]) -> Sent {
    let before = (w.balance(&v.usdc), w.record(v), w.svm.get_balance(&v.key));
    let sent = w.send(&[ix], signers);
    assert!(sent.is_err(), "should have been refused");
    assert_eq!(before, (w.balance(&v.usdc), w.record(v), w.svm.get_balance(&v.key)));
    sent
}

/// Changes one of Circle's settings, as Circle itself could.
fn edit(w: &mut World, seeds: &[&[u8]], change: impl Fn(&mut Vec<u8>)) {
    let key = pda(seeds, &circle());
    let mut account = w.svm.get_account(&key).unwrap();
    change(&mut account.data);
    w.svm.set_account(key, account).unwrap();
}

/// A stranger's return: Circle's refusal number, or none if all of it left.
#[track_caller]
fn returning(w: &mut World, v: &Vault, fee: u64) -> Option<u32> {
    let before = w.balance(&v.usdc);
    match w.return_by_stranger(v, fee) {
        Ok(burn) => {
            assert_eq!((burn, w.balance(&v.usdc)), (w.expected_burn(v, before, fee), 0));
            None
        }
        Err(TransactionError::InstructionError(_, InstructionError::Custom(n))) => {
            assert_eq!(w.balance(&v.usdc), before);
            Some(n)
        }
        Err(other) => panic!("expected a numbered refusal, got {other:?}"),
    }
}

#[track_caller]
fn owner_spends(w: &mut World, owner: &Keypair, v: &Vault, amount: u64) {
    let to = w.token_account(owner.pubkey(), 0);
    let ix = w.spend_ix(&owner.pubkey(), v, &to, amount);
    w.send(&[ix], &[owner]).unwrap();
    assert_eq!(w.balance(&to), amount);
}

fn try_open(w: &mut World, terms: Terms) -> Sent {
    let owner = w.wallet();
    let ix = w.open_ix(&owner.pubkey(), &owner.pubkey(), &terms);
    let sent = w.send(&[ix], &[&owner]);
    let exists = w.svm.get_account(&w.vault_address(&owner.pubkey(), terms.id)).is_some_and(|a| !a.data.is_empty());
    assert_eq!(exists, sent.is_ok());
    sent
}

on_both! {
    open_saves_exactly_the_signed_terms => |mut w| {
        let owner = w.wallet();
        let terms = Terms { id: 77, return_at: START + 5 * HOUR, fee_cap: 123_456, chain: ARBITRUM, ..Terms::default() };
        let v = w.open(&owner, terms, 0);
        let mut expected = owner.pubkey().to_bytes().to_vec();
        expected.extend((START + 5 * HOUR).to_le_bytes());
        expected.extend(HOME);
        expected.extend(123_456u64.to_le_bytes());
        expected.push(3);
        expected.extend(77u64.to_le_bytes());
        let record = w.record(&v);
        assert_eq!(record[..77], expected[..]);
        assert_eq!(record.len(), 78);
        assert_eq!(w.svm.get_account(&v.key).unwrap().owner, w.program);
    };

    open_limits => |mut w| {
        let t = Terms::default();
        for wait in [1_800, 1_801, 7_775_999, 7_776_000] {
            try_open(&mut w, Terms { return_at: START + wait, ..t }).unwrap();
        }
        for wait in [-1, 0, 1_799, 7_776_001] {
            assert_eq!(code(try_open(&mut w, Terms { return_at: START + wait, ..t })), DATE_OUT_OF_RANGE);
        }
        assert_eq!(code(try_open(&mut w, Terms { return_at: i64::MIN, ..t })), DATE_OUT_OF_RANGE);
        try_open(&mut w, Terms { fee_cap: 200_000, ..t }).unwrap();
        assert_eq!(code(try_open(&mut w, Terms { fee_cap: 200_001, ..t })), FEE_CAP_TOO_HIGH);
        assert_eq!(code(try_open(&mut w, Terms { home: [0; 20], ..t })), EMPTY_HOME);
        for chain in [0, 1, 2, 4, 5, 7, 255] {
            assert_eq!(code(try_open(&mut w, Terms { chain, ..t })), UNKNOWN_CHAIN);
        }
    };

    open_needs_the_owners_signature => |mut w| {
        let (attacker, owner) = (w.wallet(), w.wallet());
        let mut ix = w.open_ix(&attacker.pubkey(), &owner.pubkey(), &Terms::default());
        ix.accounts[1].is_signer = false;
        assert_eq!(code(w.send(&[ix], &[&attacker])), NOT_THE_OWNER);
    };

    open_refuses_any_other_address => |mut w| {
        let owner = w.wallet();
        let mut ix = w.open_ix(&owner.pubkey(), &owner.pubkey(), &Terms::default());
        ix.accounts[2].pubkey = Address::new_unique();
        assert_eq!(code(w.send(&[ix], &[&owner])), WRONG_ADDRESS);
    };

    a_vault_can_never_be_reopened => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let new = Terms { home: [9; 20], return_at: START + 9 * HOUR, ..Terms::default() };
        let ix = w.open_ix(&owner.pubkey(), &owner.pubkey(), &new);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner])), VAULT_EXISTS);
        // Still true after it has been emptied.
        w.set_time(START + 2 * HOUR);
        w.return_by_stranger(&v, 0).unwrap();
        let new = Terms { return_at: START + 9 * HOUR, ..new };
        let ix = w.open_ix(&owner.pubkey(), &owner.pubkey(), &new);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner])), VAULT_EXISTS);
    };

    sending_sol_first_cannot_block_a_vault => |mut w| {
        for lamports in [1_000_000, 900_000_000] {
            let owner = w.wallet();
            let key = w.vault_address(&owner.pubkey(), 1);
            w.svm.airdrop(&key, lamports).unwrap();
            w.open(&owner, Terms::default(), USD);
        }
    };

    malformed_instructions_are_refused => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), USD);
        let to = w.token_account(owner.pubkey(), 0);
        let good = [
            w.open_ix(&owner.pubkey(), &owner.pubkey(), &Terms { id: 2, ..Terms::default() }),
            w.spend_ix(&owner.pubkey(), &v, &to, 1),
        ];
        for ix in good {
            let mut long = ix.clone();
            long.data.push(0);
            let mut short = ix.clone();
            short.data.pop();
            let mut unknown = ix.clone();
            unknown.data[0] = 9;
            let empty = Instruction { data: vec![], ..ix.clone() };
            for bad in [long, short, unknown, empty] {
                assert_eq!(fault(refused(&mut w, &v, bad, &[&owner])), InstructionError::InvalidInstructionData);
            }
            let mut fewer = ix.clone();
            fewer.accounts.pop();
            let e = fault(refused(&mut w, &v, fewer, &[&owner]));
            assert!(matches!(e, InstructionError::NotEnoughAccountKeys), "{e:?}");
        }
        let message = Keypair::new();
        let mut ix = w.return_ix(&v, Some(&owner.pubkey()), &owner.pubkey(), &message.pubkey(), 0);
        for length in [0, 7, 9] {
            let mut bad = ix.clone();
            bad.data.resize(1 + length, 0);
            let e = fault(refused(&mut w, &v, bad, &[&owner, &message]));
            assert_eq!(e, InstructionError::InvalidInstructionData);
        }
        ix.accounts.pop();
        let e = fault(refused(&mut w, &v, ix.clone(), &[&owner, &message]));
        assert!(matches!(e, InstructionError::NotEnoughAccountKeys), "{e:?}");
        ix.accounts.clear();
        assert!(matches!(fault(w.send(&[ix], &[&owner])), InstructionError::NotEnoughAccountKeys));
    };

    owner_spends_an_exact_amount => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 50 * USD);
        let to = w.token_account(Address::new_unique(), 7);
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, 15_340_001);
        w.send(&[ix], &[&owner]).unwrap();
        assert_eq!((w.balance(&v.usdc), w.balance(&to)), (34_659_999, 15_340_008));
        // All of what is left, then nothing more.
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, 34_659_999);
        w.send(&[ix], &[&owner]).unwrap();
        assert_eq!((w.balance(&v.usdc), w.balance(&to)), (0, 50_000_007));
    };

    owner_can_still_spend_after_the_date => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        w.set_time(START + 48 * HOUR);
        let to = w.token_account(owner.pubkey(), 0);
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, USD);
        w.send(&[ix], &[&owner]).unwrap();
        assert_eq!(w.balance(&to), USD);
    };

    spend_refusals => |mut w| {
        let (owner, attacker) = (w.wallet(), w.wallet());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let theirs = w.open(&attacker, Terms::default(), 5 * USD);
        let to = w.token_account(attacker.pubkey(), 0);

        for at in [START, START + 48 * HOUR] {
            w.set_time(at);
            let ix = w.spend_ix(&attacker.pubkey(), &v, &to, USD);
            assert_eq!(code(refused(&mut w, &v, ix, &[&attacker])), NOT_THE_OWNER);
            let mut unsigned = w.spend_ix(&owner.pubkey(), &v, &to, USD);
            unsigned.accounts[0].is_signer = false;
            assert_eq!(code(refused(&mut w, &v, unsigned, &[&attacker])), NOT_THE_OWNER);
        }

        let ix = w.spend_ix(&owner.pubkey(), &v, &to, 0);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner])), ZERO_AMOUNT);
        // Token program error 1: insufficient funds.
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, 5 * USD + 1);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner])), 1);

        // The attacker's own vault cannot be used to reach the victim's USDC.
        // Token program error 4: owner does not match.
        let mixed = Vault { usdc: v.usdc, ..theirs };
        let ix = w.spend_ix(&attacker.pubkey(), &mixed, &to, USD);
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker])), 4);

        let mut ix = w.spend_ix(&owner.pubkey(), &v, &to, USD);
        ix.accounts[3].pubkey = Address::new_unique();
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner])), NOT_USDC);
        assert_eq!(w.balance(&to), 0);
    };

    forged_records_are_refused => |mut w| {
        let (owner, attacker) = (w.wallet(), w.wallet());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let to = w.token_account(attacker.pubkey(), 0);
        let mut forged = w.svm.get_account(&v.key).unwrap();
        forged.data[..32].copy_from_slice(attacker.pubkey().as_ref());
        forged.data[32..40].copy_from_slice(&0i64.to_le_bytes());
        // Right contents, but owned by another program.
        let other_program = Address::new_unique();
        let mut a = forged.clone();
        a.owner = attacker.pubkey();
        w.svm.set_account(other_program, a).unwrap();
        // Owned by the vault program, but the wrong size.
        let wrong_size = Address::new_unique();
        forged.data.push(0);
        w.svm.set_account(wrong_size, forged).unwrap();
        for key in [other_program, wrong_size] {
            let fake = Vault { key, ..v };
            let ix = w.spend_ix(&attacker.pubkey(), &fake, &to, USD);
            assert_eq!(code(refused(&mut w, &v, ix, &[&attacker])), NOT_A_VAULT);
            let m = Keypair::new();
            let ix = w.return_ix(&fake, None, &attacker.pubkey(), &m.pubkey(), 0);
            assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), NOT_A_VAULT);
        }
    };

    anyone_can_return_from_the_date_on => |mut w| {
        for (chain, amount, fee) in [(BASE, 50 * USD, 60_000), (ARBITRUM, 50 * USD, 75_000), (BASE, 200_001, 200_000), (BASE, 1, 0)] {
            w.set_time(START);
            let owner = w.wallet();
            let v = w.open(&owner, Terms { chain, ..Terms::default() }, amount);
            w.set_time(START + HOUR - 1);
            assert_eq!(code(w.return_by_stranger(&v, fee).map(|_| unreachable!())), TOO_EARLY);
            assert_eq!(w.balance(&v.usdc), amount);
            w.set_time(START + HOUR);
            let burn = w.return_by_stranger(&v, fee).unwrap();
            assert_eq!(burn, w.expected_burn(&v, amount, fee));
            assert_eq!(w.balance(&v.usdc), 0);
        }
    };

    owner_can_return_early_without_holding_sol => |mut w| {
        let (owner, sponsor, message) = (Keypair::new(), w.wallet(), Keypair::new());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let ix = w.return_ix(&v, Some(&owner.pubkey()), &sponsor.pubkey(), &message.pubkey(), 60_000);
        w.send(&[ix], &[&sponsor, &owner, &message]).unwrap();
        assert_eq!(w.burn(&message.pubkey()), w.expected_burn(&v, 5 * USD, 60_000));
        assert_eq!(w.balance(&v.usdc), 0);
    };

    nobody_else_can_return_early => |mut w| {
        let (owner, attacker, m) = (w.wallet(), w.wallet(), Keypair::new());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let a = attacker.pubkey();
        let ix = w.return_ix(&v, Some(&a), &a, &m.pubkey(), 0);
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), TOO_EARLY);
        let mut ix = w.return_ix(&v, Some(&owner.pubkey()), &a, &m.pubkey(), 0);
        ix.accounts[0].is_signer = false;
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), TOO_EARLY);
    };

    // Paying for the transaction is not approval, even for the owner.
    paying_is_not_approval => |mut w| {
        let (owner, m) = (w.wallet(), Keypair::new());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let ix = w.return_ix(&v, None, &owner.pubkey(), &m.pubkey(), 0);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner, &m])), TOO_EARLY);
    };

    // A program called with the vault's signature must be the real one.
    lookalike_programs_are_never_called => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let to = w.token_account(owner.pubkey(), 0);
        let mut spend = w.spend_ix(&owner.pubkey(), &v, &to, USD);
        spend.accounts[5].pubkey = w.program;
        let mut open = w.open_ix(&owner.pubkey(), &owner.pubkey(), &Terms { id: 2, ..Terms::default() });
        open.accounts[3].pubkey = w.program;
        for ix in [spend, open] {
            let e = fault(refused(&mut w, &v, ix, &[&owner]));
            assert!(matches!(e, InstructionError::MissingAccount), "{e:?}");
        }
    };

    // The vault signs for its own address, so it must not be able to pay
    // Circle's deposit or become the message account.
    the_vault_cannot_stand_in_for_the_caller => |mut w| {
        let (owner, stranger) = (w.wallet(), w.wallet());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        w.svm.airdrop(&v.key, 900_000_000).unwrap();
        w.set_time(START + HOUR);
        let m = Keypair::new();
        for slot in [2, 12] {
            let mut ix = w.return_ix(&v, None, &stranger.pubkey(), &m.pubkey(), 0);
            ix.accounts[slot].pubkey = v.key;
            ix.accounts[slot].is_signer = false;
            ix.accounts[1].is_writable = true;
            let signers: &[&Keypair] = if slot == 2 { &[&stranger, &m] } else { &[&stranger] };
            refused(&mut w, &v, ix, signers).unwrap_err();
        }
    };

    // Anyone can make a second USDC account in the vault's name. Its contents
    // go home, and the real balance is untouched.
    a_side_account_does_not_affect_the_vault => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let side = Vault { usdc: w.token_account(v.key, 9), ..v };
        w.set_time(START + HOUR);
        assert_eq!(w.return_by_stranger(&side, 0).unwrap(), w.expected_burn(&v, 9, 0));
        assert_eq!(w.balance(&v.usdc), 5 * USD);
        assert_eq!(w.return_by_stranger(&v, 0).unwrap(), w.expected_burn(&v, 5 * USD, 0));
    };

    a_blank_record_moves_nothing => |mut w| {
        let attacker = w.wallet();
        let blank = Address::new_unique();
        let mut account = w.svm.get_account(&attacker.pubkey()).unwrap();
        account.data = vec![0; 78];
        account.owner = w.program;
        w.svm.set_account(blank, account).unwrap();
        let fake = Vault { key: blank, usdc: w.token_account(blank, USD), terms: Terms::default() };
        let to = w.token_account(attacker.pubkey(), 0);
        let ix = w.spend_ix(&attacker.pubkey(), &fake, &to, 1);
        assert_eq!(code(refused(&mut w, &fake, ix, &[&attacker])), NOT_THE_OWNER);
        let m = Keypair::new();
        let ix = w.return_ix(&fake, None, &attacker.pubkey(), &m.pubkey(), 0);
        refused(&mut w, &fake, ix, &[&attacker, &m]).unwrap_err();
    };

    // Known limit: Circle moves at most 10 million USDC per message.
    circles_message_limit => |mut w| {
        let owner = w.wallet();
        let limit = 10_000_000 * USD;
        let v = w.open(&owner, Terms::default(), limit);
        w.set_time(START + HOUR);
        assert_eq!(w.return_by_stranger(&v, 0).unwrap(), w.expected_burn(&v, limit, 0));
        w.deposit(&v, limit + 1);
        assert!(w.return_by_stranger(&v, 0).is_err());
        // The owner can still bring it back under the limit.
        let to = w.token_account(owner.pubkey(), 0);
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, 1);
        w.send(&[ix], &[&owner]).unwrap();
        assert_eq!(w.return_by_stranger(&v, 0).unwrap().amount, limit);
    };

    // Circle can switch on a minimum fee, a share of the amount. It is off today.
    // The vault's cap is a flat sum, so a big enough vault could not pay it.
    circle_minimum_fee_blocks_big_returns => |mut w| {
        let owner = w.wallet();
        let edge = 2_000 * USD; // One basis point of this is exactly the 0.20 cap.
        let v = w.open(&owner, Terms::default(), edge);
        w.set_time(START + HOUR);
        edit(&mut w, &[b"token_messenger"], |d| d[173..177].copy_from_slice(&1_000u32.to_le_bytes()));
        assert_eq!(returning(&mut w, &v, 0), Some(6026));
        assert_eq!(returning(&mut w, &v, 199_999), Some(6026));
        assert_eq!(returning(&mut w, &v, 200_000), None);
        w.deposit(&v, edge + USD);
        assert_eq!(returning(&mut w, &v, 200_000), Some(6026));
        // The owner can still bring it back to a size that goes home.
        owner_spends(&mut w, &owner, &v, USD);
        assert_eq!(returning(&mut w, &v, 200_000), None);
    };

    circle_pausing_or_blocking_stops_returns_not_spending => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        w.set_time(START + HOUR);
        edit(&mut w, &[b"token_minter"], |d| d[72] = 1);
        assert_eq!(returning(&mut w, &v, 0), Some(6002));
        owner_spends(&mut w, &owner, &v, USD);
        edit(&mut w, &[b"token_minter"], |d| d[72] = 0);

        let blocked = pda(&[b"denylist_account", v.key.as_ref()], &circle());
        let mark = Account { lamports: 2_000_000, data: vec![1; 9], owner: circle(), executable: false, rent_epoch: u64::MAX };
        w.svm.set_account(blocked, mark).unwrap();
        assert_eq!(returning(&mut w, &v, 0), Some(6021));
        owner_spends(&mut w, &owner, &v, USD);
        w.svm.set_account(blocked, Account::default()).unwrap();
        assert_eq!(returning(&mut w, &v, 0), None);
    };

    return_fee_and_balance_refusals => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms { fee_cap: 100_000, ..Terms::default() }, 100_000);
        w.set_time(START + HOUR);
        let try_fee = |w: &mut World, fee| {
            let (s, m) = (w.wallet(), Keypair::new());
            let ix = w.return_ix(&v, None, &s.pubkey(), &m.pubkey(), fee);
            code(refused(w, &v, ix, &[&s, &m]))
        };
        assert_eq!(try_fee(&mut w, 100_001), FEE_ABOVE_CAP);
        assert_eq!(try_fee(&mut w, u64::MAX), FEE_ABOVE_CAP);
        assert_eq!(try_fee(&mut w, 100_000), NOTHING_TO_RETURN);
        // The owner's approval does not lift the cap.
        let m = Keypair::new();
        let ix = w.return_ix(&v, Some(&owner.pubkey()), &owner.pubkey(), &m.pubkey(), 100_001);
        assert_eq!(code(refused(&mut w, &v, ix, &[&owner, &m])), FEE_ABOVE_CAP);
        w.return_by_stranger(&v, 99_999).unwrap();
        assert_eq!(code(w.return_by_stranger(&v, 0).map(|_| unreachable!())), NOTHING_TO_RETURN);
    };

    late_deposits_go_home_too => |mut w| {
        let owner = w.wallet();
        let v = w.open(&owner, Terms::default(), 5 * USD);
        w.set_time(START + HOUR);
        w.return_by_stranger(&v, 60_000).unwrap();
        w.deposit(&v, 3 * USD);
        assert_eq!(w.return_by_stranger(&v, 60_000).unwrap(), w.expected_burn(&v, 3 * USD, 60_000));
        assert_eq!(w.balance(&v.usdc), 0);
    };

    swapped_return_accounts_are_refused => |mut w| {
        let (owner, attacker) = (w.wallet(), w.wallet());
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let theirs = w.open(&attacker, Terms { home: [9; 20], ..Terms::default() }, USD);
        w.set_time(START + HOUR);
        let a = attacker.pubkey();
        let m = Keypair::new();
        let base = w.return_ix(&v, None, &a, &m.pubkey(), 0);

        // The attacker's vault, pointing at the victim's USDC.
        let mixed = Vault { usdc: v.usdc, ..theirs };
        let ix = w.return_ix(&mixed, None, &a, &m.pubkey(), 0);
        let stolen = code(refused(&mut w, &v, ix, &[&attacker, &m]));
        // Anchor 2001: the token account does not belong to this vault.
        assert_eq!(stolen, 2001);

        // Another chain's settings.
        let wrong_chain = Vault { terms: Terms { chain: ARBITRUM, ..v.terms }, ..v };
        let ix = w.return_ix(&wrong_chain, None, &a, &m.pubkey(), 0);
        // Circle 6007: InvalidDestinationDomain.
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), 6007);

        let mut ix = base.clone();
        ix.accounts[11].pubkey = Address::new_unique();
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), NOT_USDC);

        // Not a token account at all.
        let mut ix = base.clone();
        ix.accounts[4].pubkey = a;
        assert_eq!(code(refused(&mut w, &v, ix, &[&attacker, &m])), NOT_USDC);

        // A lookalike in place of Circle's program.
        let mut ix = base.clone();
        let fake = w.program;
        ix.accounts[14].pubkey = fake;
        ix.accounts[18].pubkey = fake;
        let e = fault(refused(&mut w, &v, ix, &[&attacker, &m]));
        assert!(matches!(e, InstructionError::MissingAccount), "{e:?}");

        // The caller must really sign to pay.
        let payer = w.wallet();
        let mut ix = base.clone();
        ix.accounts[2].is_signer = false;
        ix.accounts[2].pubkey = owner.pubkey();
        let e = fault(refused(&mut w, &v, ix, &[&payer, &m]));
        assert_eq!(e, InstructionError::PrivilegeEscalation);

        // Control: the untouched instruction works.
        w.send(&[base], &[&attacker, &m]).unwrap();
        assert_eq!(w.burn(&m.pubkey()), w.expected_burn(&v, 5 * USD, 0));
    };

    one_vault_never_touches_another => |mut w| {
        let owner = w.wallet();
        let first = w.open(&owner, Terms { id: 1, ..Terms::default() }, 5 * USD);
        let second = w.open(&owner, Terms { id: 2, home: [9; 20], ..Terms::default() }, 7 * USD);
        w.set_time(START + HOUR);
        assert_eq!(w.return_by_stranger(&first, 0).unwrap(), w.expected_burn(&first, 5 * USD, 0));
        assert_eq!((w.balance(&first.usdc), w.balance(&second.usdc)), (0, 7 * USD));
    };

    compute_budgets => |mut w| {
        let owner = w.wallet();
        let sponsor = w.wallet();
        let ix = w.open_ix(&sponsor.pubkey(), &owner.pubkey(), &Terms { id: 5, ..Terms::default() });
        let open = w.send(&[ix], &[&sponsor, &owner]).unwrap().compute_units_consumed;
        let v = w.open(&owner, Terms::default(), 5 * USD);
        let to = w.token_account(owner.pubkey(), 0);
        let ix = w.spend_ix(&owner.pubkey(), &v, &to, USD);
        let spend = w.send(&[ix], &[&owner]).unwrap().compute_units_consumed;
        let m = Keypair::new();
        let ix = w.return_ix(&v, Some(&owner.pubkey()), &sponsor.pubkey(), &m.pubkey(), 0);
        let back = w.send(&[ix], &[&sponsor, &owner, &m]).unwrap().compute_units_consumed;
        println!("compute units on {:?}: open {open}, spend {spend}, return {back}", w.net);
        assert!(back < 100_000 && spend < 30_000 && open < 50_000);
    };
}
