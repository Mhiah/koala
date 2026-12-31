//! Random sequences of actions by two owners and a stranger across moving
//! dates. A simple model, written from the plan and not from the program, says
//! what each action should do. After every action these must hold:
//!
//! A. USDC in = USDC still held + spends the owner signed + returns home
//! B. no vault's terms ever change
//! C. nothing returns before the date without the owner
//! D. after the date a stranger can always return any balance above the cap
//! E. the fee never exceeds the cap
//! F. acting on one vault never changes another
//!
//! KOALA_CASES sets the sequences per batch. Failing cases are saved in
//! failing-sequences.txt and replayed on every later run.

use koala_vault_tests::*;
use proptest::{prelude::*, test_runner::FileFailurePersistence};
use std::{cell::RefCell, collections::BTreeMap};

const OWNERS: [usize; 3] = [0, 0, 1];
/// Stands for whoever owns the vault, so most actions are ones that could work.
const ITS_OWNER: usize = 9;

#[derive(Clone, Debug)]
enum Action {
    Deposit {
        v: usize,
        amount: u64,
    },
    /// Spends `percent` of the balance, plus `extra`.
    Spend {
        v: usize,
        who: usize,
        signs: bool,
        percent: u64,
        extra: u64,
    },
    Return {
        v: usize,
        who: usize,
        signs: bool,
        fee: u64,
    },
    /// Uses vault `v` to reach the USDC of vault `other`.
    CrossSpend {
        v: usize,
        other: usize,
    },
    CrossReturn {
        v: usize,
        other: usize,
    },
    Reopen {
        v: usize,
    },
    Wait {
        seconds: i64,
    },
}

#[derive(Clone, Debug)]
struct Setup {
    wait: i64,
    fee_cap: u64,
    chain: u8,
    amount: u64,
}

fn setup() -> impl Strategy<Value = Setup> {
    (1_800i64..=200_000, 0u64..=200_000, prop_oneof![Just(BASE), Just(ARBITRUM)], 0u64..=60 * USD)
        .prop_map(|(wait, fee_cap, chain, amount)| Setup { wait, fee_cap, chain, amount })
}

fn action() -> impl Strategy<Value = Action> {
    let v = 0usize..3;
    // Person 2 is a stranger who owns nothing.
    let who = prop_oneof![2 => Just(ITS_OWNER), 1 => 0usize..3];
    let fee = prop_oneof![2 => 0u64..=60_000, 1 => 0u64..=210_000];
    prop_oneof![
        3 => (v.clone(), 1u64..60 * USD).prop_map(|(v, amount)| Action::Deposit { v, amount }),
        5 => (v.clone(), who.clone(), prop::bool::weighted(0.9), 0u64..=101, 0u64..3)
            .prop_map(|(v, who, signs, percent, extra)| Action::Spend { v, who, signs, percent, extra }),
        5 => (v.clone(), who, any::<bool>(), fee)
            .prop_map(|(v, who, signs, fee)| Action::Return { v, who, signs, fee }),
        1 => (v.clone(), 0usize..3).prop_map(|(v, other)| Action::CrossSpend { v, other }),
        1 => (v.clone(), 0usize..3).prop_map(|(v, other)| Action::CrossReturn { v, other }),
        1 => v.prop_map(|v| Action::Reopen { v }),
        4 => (1i64..60_000).prop_map(|seconds| Action::Wait { seconds }),
    ]
}

#[derive(Default)]
struct Ledger {
    paid_in: u64,
    held: u64,
    spent: u64,
    home: u64,
}

thread_local! {
    static COUNTS: RefCell<BTreeMap<String, u64>> = RefCell::default();
}
fn count(what: &str, accepted: bool) {
    let key = format!("{what} {}", if accepted { "accepted" } else { "refused" });
    COUNTS.with_borrow_mut(|c| *c.entry(key).or_default() += 1);
}

fn run(fresh: &World, setups: &[Setup], actions: &[Action]) {
    let mut w = fresh.clone();
    let people = [w.wallet(), w.wallet(), w.wallet()];
    let shop = w.token_account(Address::new_unique(), 0);
    let mut vaults = Vec::new();
    let mut ledger = Vec::new();
    for (i, s) in setups.iter().enumerate() {
        let terms = Terms {
            id: i as u64,
            return_at: START + s.wait,
            home: [i as u8 + 1; 20],
            fee_cap: s.fee_cap,
            chain: s.chain,
        };
        vaults.push(w.open(&people[OWNERS[i]], terms, s.amount));
        ledger.push(Ledger { paid_in: s.amount, held: s.amount, ..Ledger::default() });
    }
    let records: Vec<_> = vaults.iter().map(|v| w.record(v)).collect();

    for action in actions {
        match *action {
            Action::Wait { seconds } => {
                let at = w.now() + seconds;
                w.set_time(at);
            }
            Action::Deposit { v, amount } => {
                w.deposit(&vaults[v], amount);
                ledger[v].paid_in += amount;
                ledger[v].held += amount;
            }
            Action::Spend { v, who, signs, percent, extra } => {
                let who = if who == ITS_OWNER { OWNERS[v] } else { who };
                let amount = ledger[v].held * percent / 100 + extra;
                let mut ix = w.spend_ix(&people[who].pubkey(), &vaults[v], &shop, amount);
                ix.accounts[0].is_signer = signs;
                let payer = w.wallet();
                let signers: &[&Keypair] = if signs { &[&payer, &people[who]] } else { &[&payer] };
                let accepted = w.send(&[ix], signers).is_ok();
                let should = signs && who == OWNERS[v] && amount > 0 && amount <= ledger[v].held;
                assert_eq!(accepted, should, "{action:?}");
                count("spend", accepted);
                if accepted {
                    ledger[v].held -= amount;
                    ledger[v].spent += amount;
                }
            }
            Action::Return { v, who, signs, fee } => {
                let who = if who == ITS_OWNER { OWNERS[v] } else { who };
                let (payer, message) = (w.wallet(), Keypair::new());
                let mut ix =
                    w.return_ix(&vaults[v], Some(&people[who].pubkey()), &payer.pubkey(), &message.pubkey(), fee);
                ix.accounts[0].is_signer = signs;
                let signers: &[&Keypair] = if signs { &[&payer, &message, &people[who]] } else { &[&payer, &message] };
                let accepted = w.send(&[ix], signers).is_ok();
                let due = w.now() >= START + setups[v].wait;
                let owner = signs && who == OWNERS[v];
                let should = (due || owner) && fee <= setups[v].fee_cap && ledger[v].held > fee;
                assert_eq!(accepted, should, "{action:?}");
                count(if due { "return after date" } else { "return before date" }, accepted);
                if accepted {
                    let held = ledger[v].held;
                    assert_eq!(w.burn(&message.pubkey()), w.expected_burn(&vaults[v], held, fee));
                    ledger[v].home += held;
                    ledger[v].held = 0;
                }
            }
            Action::CrossSpend { v, other } if v != other => {
                let owner = &people[OWNERS[v]];
                let mixed = Vault { usdc: vaults[other].usdc, ..vaults[v] };
                let ix = w.spend_ix(&owner.pubkey(), &mixed, &shop, 1);
                // Token program: 1 is too little money, 4 is the wrong owner.
                let expected = if ledger[other].held == 0 { 1 } else { 4 };
                assert_eq!(code(w.send(&[ix], &[owner])), expected, "{action:?}");
                count("spend from another vault", false);
            }
            Action::CrossReturn { v, other } if v != other => {
                let (owner, message) = (&people[OWNERS[v]], Keypair::new());
                let mixed = Vault { usdc: vaults[other].usdc, ..vaults[v] };
                let ix = w.return_ix(&mixed, Some(&owner.pubkey()), &owner.pubkey(), &message.pubkey(), 0);
                let expected = if ledger[other].held == 0 { NOTHING_TO_RETURN } else { 2001 };
                assert_eq!(code(w.send(&[ix], &[owner, &message])), expected, "{action:?}");
                count("return from another vault", false);
            }
            Action::CrossSpend { .. } | Action::CrossReturn { .. } => {}
            Action::Reopen { v } => {
                let owner = &people[OWNERS[v]];
                let terms = Terms { id: v as u64, return_at: w.now() + HOUR, home: [0xEE; 20], ..Terms::default() };
                let ix = w.open_ix(&owner.pubkey(), &owner.pubkey(), &terms);
                assert_eq!(code(w.send(&[ix], &[owner])), VAULT_EXISTS, "{action:?}");
                count("reopen", false);
            }
        }
        let mut spent = 0;
        for (i, l) in ledger.iter().enumerate() {
            assert_eq!(w.balance(&vaults[i].usdc), l.held, "vault {i} after {action:?}");
            assert_eq!(l.paid_in, l.held + l.spent + l.home);
            assert_eq!(w.record(&vaults[i]), records[i], "terms of vault {i} after {action:?}");
            spent += l.spent;
        }
        assert_eq!(w.balance(&shop), spent);
    }

    // Whatever happened, the money can still get home without its owner.
    let last = setups.iter().map(|s| START + s.wait).max().unwrap();
    w.set_time(last.max(w.now()));
    for (i, s) in setups.iter().enumerate() {
        if ledger[i].held > s.fee_cap {
            let burn = w.return_by_stranger(&vaults[i], s.fee_cap).expect("a due vault can always go home");
            assert_eq!(burn, w.expected_burn(&vaults[i], ledger[i].held, s.fee_cap));
            count("final return by a stranger", true);
        }
    }
}

fn batch(net: Net) {
    let cases = std::env::var("KOALA_CASES").map_or(50, |n| n.parse().unwrap());
    let fresh = World::new(net);
    let config = ProptestConfig {
        cases,
        failure_persistence: Some(Box::new(FileFailurePersistence::Direct("tests/failing-sequences.txt"))),
        ..ProptestConfig::default()
    };
    proptest!(config, |(setups in prop::collection::vec(setup(), 3), actions in prop::collection::vec(action(), 1..25))| {
        COUNTS.with_borrow_mut(|c| *c.entry("sequences".into()).or_default() += 1);
        run(&fresh, &setups, &actions);
    });
    COUNTS.with_borrow(|c| {
        for (what, n) in c {
            println!("COUNT {net:?} {what}: {n}");
        }
    });
}

#[test]
fn devnet_1() {
    batch(Net::Devnet)
}
#[test]
fn devnet_2() {
    batch(Net::Devnet)
}
#[test]
fn devnet_3() {
    batch(Net::Devnet)
}
#[test]
fn mainnet_1() {
    batch(Net::Mainnet)
}
#[test]
fn mainnet_2() {
    batch(Net::Mainnet)
}
#[test]
fn mainnet_3() {
    batch(Net::Mainnet)
}
