//! Koala vault. USDC leaves a vault in only two ways:
//!
//! 1. the owner signs for it, or
//! 2. the return date has passed, and all of it goes to the home address saved
//!    when the vault was opened.
//!
//! There is no admin, no pause and no way to edit a vault. A vault is one
//! program-derived account that holds its terms and owns its USDC account. The
//! terms are written once, by `open`, and never again.

#![cfg_attr(kani, allow(dead_code))]

use pinocchio::{
    account_info::AccountInfo,
    entrypoint,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};
use pinocchio_pubkey::pubkey;

pub mod rules;
use rules::Refusal;

#[cfg(feature = "devnet")]
const USDC: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
#[cfg(not(feature = "devnet"))]
const USDC: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const USDC_DECIMALS: u8 = 6;

/// Circle's TokenMessengerMinterV2, the same address on devnet and mainnet.
const CIRCLE: Pubkey = pubkey!("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe");
const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM_PROGRAM: Pubkey = [0u8; 32];

/// Anchor discriminator of Circle's `deposit_for_burn_with_hook`.
const BURN_WITH_HOOK: [u8; 8] = [111, 245, 62, 131, 204, 108, 223, 155];
const BURN_DATA_LEN: usize = 132;
/// Accounts Circle's burn instruction takes, in its IDL order.
const CIRCLE_ACCOUNTS: usize = 18;
/// Circle waits for full finality, which costs nothing extra.
const STANDARD_FINALITY: u32 = 2000;

/// Layout: owner 32 | return_at 8 | home 20 | fee_cap 8 | chain 1 | id 8 | bump 1
const VAULT_LEN: usize = 78;

struct Vault {
    owner: Pubkey,
    return_at: i64,
    home: [u8; 20],
    fee_cap: u64,
    chain: u8,
    id: [u8; 8],
    bump: [u8; 1],
}

impl Vault {
    /// Only this program can write to accounts it owns, and only `open` does.
    /// Anyone can create a blank one, but its all-zero terms name no owner who
    /// could sign, and their seeds do not match its address, so nothing moves.
    fn load(program_id: &Pubkey, account: &AccountInfo) -> Result<Self, ProgramError> {
        if !account.is_owned_by(program_id) || account.data_len() != VAULT_LEN {
            return refuse(Refusal::NotAVault);
        }
        let d = account.try_borrow_data()?;
        Ok(Self {
            owner: bytes(&d, 0),
            return_at: i64::from_le_bytes(bytes(&d, 32)),
            home: bytes(&d, 40),
            fee_cap: u64::from_le_bytes(bytes(&d, 60)),
            chain: d[68],
            id: bytes(&d, 69),
            bump: [d[77]],
        })
    }

    fn seeds(&self) -> [Seed<'_>; 4] {
        [
            Seed::from(b"vault".as_ref()),
            Seed::from(self.owner.as_ref()),
            Seed::from(self.id.as_ref()),
            Seed::from(self.bump.as_ref()),
        ]
    }
}

fn refuse<T>(why: Refusal) -> Result<T, ProgramError> {
    Err(ProgramError::Custom(why as u32))
}

/// Copies N bytes from a slice whose length the caller has already checked.
fn bytes<const N: usize>(from: &[u8], at: usize) -> [u8; N] {
    let mut out = [0u8; N];
    out.copy_from_slice(&from[at..at + N]);
    out
}

entrypoint!(process);

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    match data.split_first() {
        Some((0, terms)) if terms.len() == 45 => open(program_id, accounts, terms),
        Some((1, amount)) if amount.len() == 8 => spend(program_id, accounts, u64::from_le_bytes(bytes(amount, 0))),
        Some((2, fee)) if fee.len() == 8 => return_home(program_id, accounts, u64::from_le_bytes(bytes(fee, 0))),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// Opens a vault and fixes its terms for good.
///
/// Data: id 8 | return_at 8 | home 20 | fee_cap 8 | chain 1
/// Accounts: payer (signer, writable), owner (signer), vault (writable), system program
fn open(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [payer, owner, vault, _system] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !owner.is_signer() {
        return refuse(Refusal::NotTheOwner);
    }
    let id: [u8; 8] = bytes(data, 0);
    let return_at = i64::from_le_bytes(bytes(data, 8));
    let home: [u8; 20] = bytes(data, 16);
    let fee_cap = u64::from_le_bytes(bytes(data, 36));
    let chain = data[44];
    if let Err(why) = rules::check_terms(Clock::get()?.unix_timestamp, return_at, &home, fee_cap, chain) {
        return refuse(why);
    }

    let (expected, bump) = find_program_address(&[b"vault", owner.key(), &id], program_id);
    if expected != *vault.key() {
        return refuse(Refusal::WrongAddress);
    }
    if vault.data_len() != 0 {
        return refuse(Refusal::VaultExists);
    }

    // The system program's CreateAccount refuses an address that already holds
    // SOL, so anyone could block a vault by sending it dust. Funding, sizing
    // and assigning it separately has no such problem.
    let rent = Rent::get()?.minimum_balance(VAULT_LEN);
    let missing = rent.saturating_sub(vault.lamports());
    if missing > 0 {
        let mut transfer = [0u8; 12];
        transfer[0] = 2;
        transfer[4..].copy_from_slice(&missing.to_le_bytes());
        invoke(
            &Instruction {
                program_id: &SYSTEM_PROGRAM,
                accounts: &[AccountMeta::new(payer.key(), true, true), AccountMeta::new(vault.key(), true, false)],
                data: &transfer,
            },
            &[payer, vault],
        )?;
    }
    let bump = [bump];
    let seeds = [
        Seed::from(b"vault".as_ref()),
        Seed::from(owner.key().as_ref()),
        Seed::from(id.as_ref()),
        Seed::from(bump.as_ref()),
    ];
    let mut allocate = [0u8; 12];
    allocate[0] = 8;
    allocate[4..].copy_from_slice(&(VAULT_LEN as u64).to_le_bytes());
    let mut assign = [0u8; 36];
    assign[0] = 1;
    assign[4..].copy_from_slice(program_id);
    for data in [&allocate[..], &assign[..]] {
        invoke_signed(
            &Instruction { program_id: &SYSTEM_PROGRAM, accounts: &[AccountMeta::new(vault.key(), true, true)], data },
            &[vault],
            &[Signer::from(&seeds)],
        )?;
    }

    let mut d = vault.try_borrow_mut_data()?;
    d[..32].copy_from_slice(owner.key());
    d[32..69].copy_from_slice(&data[8..45]);
    d[69..77].copy_from_slice(&id);
    d[77] = bump[0];
    Ok(())
}

/// Sends an exact amount of USDC wherever the owner signs for it to go.
///
/// Data: amount 8
/// Accounts: owner (signer), vault, vault USDC (writable), USDC mint,
/// destination USDC account (writable), token program
fn spend(program_id: &Pubkey, accounts: &[AccountInfo], amount: u64) -> ProgramResult {
    let [owner, vault, from, mint, to, _token_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let terms = Vault::load(program_id, vault)?;
    if !owner.is_signer() || *owner.key() != terms.owner {
        return refuse(Refusal::NotTheOwner);
    }
    if amount == 0 {
        return refuse(Refusal::ZeroAmount);
    }
    if *mint.key() != USDC {
        return refuse(Refusal::NotUsdc);
    }

    // TransferChecked. The token program refuses an amount above the balance,
    // and any source account this vault does not own.
    let mut data = [0u8; 10];
    data[0] = 12;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    data[9] = USDC_DECIMALS;
    invoke_signed(
        &Instruction {
            program_id: &TOKEN_PROGRAM,
            accounts: &[
                AccountMeta::new(from.key(), true, false),
                AccountMeta::new(mint.key(), false, false),
                AccountMeta::new(to.key(), true, false),
                AccountMeta::new(vault.key(), false, true),
            ],
            data: &data,
        },
        &[from, mint, to, vault],
        &[Signer::from(&terms.seeds())],
    )
}

/// Sends everything in the vault to its saved home address through Circle.
///
/// Anyone may call this from the return date on, and the owner at any time. The
/// caller chooses only the fee, up to the saved cap. The caller also pays
/// Circle's message deposit, which Circle lets them reclaim later, so a vault
/// never needs SOL of its own.
///
/// Data: fee 8
/// Accounts: approver (the owner, signing, to return early; otherwise any
/// account), then Circle's 18 burn accounts in IDL order. The first of those is
/// the vault and the second is the caller.
fn return_home(program_id: &Pubkey, accounts: &[AccountInfo], fee: u64) -> ProgramResult {
    let Some((approver, circle)) = accounts.split_first() else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if circle.len() != CIRCLE_ACCOUNTS {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let terms = Vault::load(program_id, &circle[0])?;
    if *circle[10].key() != USDC {
        return refuse(Refusal::NotUsdc);
    }
    // Circle's program refuses a source account this vault does not own.
    let balance = {
        let token = circle[3].try_borrow_data()?;
        if token.len() < 72 {
            return refuse(Refusal::NotUsdc);
        }
        u64::from_le_bytes(bytes(&token, 64))
    };
    let owner_signed = approver.is_signer() && *approver.key() == terms.owner;
    let now = Clock::get()?.unix_timestamp;
    if let Err(why) = rules::check_return(now, terms.return_at, owner_signed, balance, fee, terms.fee_cap) {
        return refuse(why);
    }

    // DepositForBurnWithHookParams. Bytes 52..84, the destination caller, stay
    // zero so anyone may complete the delivery if Circle does not.
    let mut data = [0u8; BURN_DATA_LEN];
    data[..8].copy_from_slice(&BURN_WITH_HOOK);
    data[8..16].copy_from_slice(&balance.to_le_bytes());
    data[16] = terms.chain;
    data[32..52].copy_from_slice(&terms.home);
    data[84..92].copy_from_slice(&fee.to_le_bytes());
    data[92..96].copy_from_slice(&STANDARD_FINALITY.to_le_bytes());
    data[96..100].copy_from_slice(&32u32.to_le_bytes());
    data[100..112].copy_from_slice(b"cctp-forward");

    let metas: [AccountMeta; CIRCLE_ACCOUNTS] = core::array::from_fn(|i| {
        AccountMeta::new(circle[i].key(), matches!(i, 1 | 3 | 5 | 9 | 10 | 11), matches!(i, 0 | 1 | 11))
    });
    let infos: [&AccountInfo; CIRCLE_ACCOUNTS] = core::array::from_fn(|i| &circle[i]);
    invoke_signed(
        &Instruction { program_id: &CIRCLE, accounts: &metas, data: &data },
        &infos,
        &[Signer::from(&terms.seeds())],
    )
}
