//! Runs the built vault program against copies of Circle's real CCTP V2 programs
//! and settings, taken from devnet and mainnet by scripts/fetch-fixtures.sh.
//! Only the USDC balances are made up.

use base64::{engine::general_purpose::STANDARD, Engine};
use litesvm::{types::TransactionMetadata, LiteSVM};
use solana_account::Account;
pub use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{error::InstructionError, AccountMeta, Instruction};
pub use solana_keypair::Keypair;
pub use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use std::{path::PathBuf, str::FromStr};

pub const START: i64 = 1_800_000_000;
pub const HOUR: i64 = 3_600;
pub const USD: u64 = 1_000_000;
pub const HOME: [u8; 20] = [0xA7; 20];
pub const BASE: u8 = 6;
pub const ARBITRUM: u8 = 3;

pub const TOO_EARLY: u32 = 100;
pub const NOT_A_VAULT: u32 = 101;
pub const NOT_THE_OWNER: u32 = 102;
pub const VAULT_EXISTS: u32 = 103;
pub const EMPTY_HOME: u32 = 104;
pub const UNKNOWN_CHAIN: u32 = 105;
pub const DATE_OUT_OF_RANGE: u32 = 106;
pub const FEE_CAP_TOO_HIGH: u32 = 107;
pub const FEE_ABOVE_CAP: u32 = 108;
pub const NOTHING_TO_RETURN: u32 = 109;
pub const ZERO_AMOUNT: u32 = 110;
pub const NOT_USDC: u32 = 111;
pub const WRONG_ADDRESS: u32 = 112;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Net {
    Devnet,
    Mainnet,
}

impl Net {
    fn name(self) -> &'static str {
        match self {
            Net::Devnet => "devnet",
            Net::Mainnet => "mainnet",
        }
    }
}

pub fn addr(s: &str) -> Address {
    Address::from_str(s).unwrap()
}
pub fn circle() -> Address {
    addr("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe")
}
pub fn transmitter() -> Address {
    addr("CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC")
}
pub fn token_program() -> Address {
    addr("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
}
pub fn system() -> Address {
    Address::default()
}
pub fn pda(seeds: &[&[u8]], program: &Address) -> Address {
    Address::find_program_address(seeds, program).0
}

#[derive(Clone, Copy, Debug)]
pub struct Terms {
    pub id: u64,
    pub return_at: i64,
    pub home: [u8; 20],
    pub fee_cap: u64,
    pub chain: u8,
}

impl Default for Terms {
    fn default() -> Self {
        Self { id: 1, return_at: START + HOUR, home: HOME, fee_cap: 200_000, chain: BASE }
    }
}

/// An open vault, as the tests know it.
#[derive(Clone, Copy, Debug)]
pub struct Vault {
    pub key: Address,
    pub usdc: Address,
    pub terms: Terms,
}

/// What Circle's program recorded for delivery on the other chain.
#[derive(Debug, PartialEq, Eq)]
pub struct Burn {
    pub chain: u32,
    pub token: [u8; 32],
    pub recipient: [u8; 32],
    pub amount: u64,
    pub max_fee: u64,
    pub sender: [u8; 32],
    pub destination_caller: [u8; 32],
    pub finality: u32,
    pub hook: Vec<u8>,
}

#[derive(Clone)]
pub struct World {
    pub svm: LiteSVM,
    pub net: Net,
    pub program: Address,
    pub usdc: Address,
}

pub type Sent = Result<TransactionMetadata, TransactionError>;

/// The program's own error number, or a panic naming what really happened.
#[track_caller]
pub fn code(sent: Sent) -> u32 {
    match sent {
        Err(TransactionError::InstructionError(_, InstructionError::Custom(n))) => n,
        other => panic!("expected a numbered refusal, got {other:?}"),
    }
}

#[track_caller]
pub fn fault(sent: Sent) -> InstructionError {
    match sent {
        Err(TransactionError::InstructionError(_, e)) => e,
        other => panic!("expected an instruction error, got {other:?}"),
    }
}

impl World {
    pub fn new(net: Net) -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let fixtures = root.join("fixtures").join(net.name());
        // KOALA_BUILD lets the removed-check tests point at a damaged build.
        let build = std::env::var("KOALA_BUILD")
            .map(PathBuf::from)
            .unwrap_or_else(|_| root.join("../../contracts/vault/target"));
        let program = Address::new_from_array([42; 32]);
        let usdc = match net {
            Net::Devnet => addr("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
            Net::Mainnet => addr("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
        };
        let mut svm = LiteSVM::new();
        let so = build.join(net.name()).join("koala_vault.so");
        svm.add_program_from_file(program, &so)
            .unwrap_or_else(|e| panic!("run scripts/build.sh first ({}): {e:?}", so.display()));
        svm.add_program_from_file(circle(), fixtures.join("token_messenger_minter_v2.so")).unwrap();
        svm.add_program_from_file(transmitter(), fixtures.join("message_transmitter_v2.so")).unwrap();
        for name in [
            "message_transmitter",
            "token_messenger",
            "token_minter",
            "remote_base",
            "remote_arbitrum",
            "local_token",
            "usdc_mint",
        ] {
            let text = std::fs::read_to_string(fixtures.join(format!("{name}.json"))).unwrap();
            let json: serde_json::Value = serde_json::from_str(&text).unwrap();
            let account = &json["account"];
            svm.set_account(
                addr(json["pubkey"].as_str().unwrap()),
                Account {
                    lamports: account["lamports"].as_u64().unwrap(),
                    data: STANDARD.decode(account["data"][0].as_str().unwrap()).unwrap(),
                    owner: addr(account["owner"].as_str().unwrap()),
                    executable: false,
                    rent_epoch: u64::MAX,
                },
            )
            .unwrap();
        }
        let mut world = Self { svm, net, program, usdc };
        world.set_time(START);
        world
    }

    pub fn wallet(&mut self) -> Keypair {
        let key = Keypair::new();
        self.svm.airdrop(&key.pubkey(), 1_000_000_000).unwrap();
        key
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
    pub fn set_time(&mut self, at: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = at;
        self.svm.set_sysvar(&clock);
    }

    /// The first signer pays the network fee.
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Sent {
        self.svm.expire_blockhash();
        let tx =
            Transaction::new_signed_with_payer(ixs, Some(&signers[0].pubkey()), signers, self.svm.latest_blockhash());
        self.svm.send_transaction(tx).map_err(|failed| failed.err)
    }

    /// Writes a USDC account directly, since the tests cannot mint real USDC.
    pub fn set_token(&mut self, key: Address, mint: Address, owner: Address, amount: u64) {
        let mut data = vec![0u8; 165];
        data[..32].copy_from_slice(mint.as_ref());
        data[32..64].copy_from_slice(owner.as_ref());
        data[64..72].copy_from_slice(&amount.to_le_bytes());
        data[108] = 1;
        let lamports = self.svm.minimum_balance_for_rent_exemption(165);
        self.svm
            .set_account(
                key,
                Account { lamports, data, owner: token_program(), executable: false, rent_epoch: u64::MAX },
            )
            .unwrap();
    }
    pub fn token_account(&mut self, owner: Address, amount: u64) -> Address {
        let key = Address::new_unique();
        self.set_token(key, self.usdc, owner, amount);
        key
    }
    pub fn balance(&self, token: &Address) -> u64 {
        u64::from_le_bytes(self.svm.get_account(token).unwrap().data[64..72].try_into().unwrap())
    }
    pub fn deposit(&mut self, vault: &Vault, amount: u64) {
        let total = self.balance(&vault.usdc) + amount;
        self.set_token(vault.usdc, self.usdc, vault.key, total);
    }
    pub fn record(&self, vault: &Vault) -> Vec<u8> {
        self.svm.get_account(&vault.key).unwrap().data
    }

    pub fn vault_address(&self, owner: &Address, id: u64) -> Address {
        pda(&[b"vault", owner.as_ref(), &id.to_le_bytes()], &self.program)
    }

    pub fn open_ix(&self, payer: &Address, owner: &Address, t: &Terms) -> Instruction {
        let mut data = vec![0u8];
        data.extend(t.id.to_le_bytes());
        data.extend(t.return_at.to_le_bytes());
        data.extend(t.home);
        data.extend(t.fee_cap.to_le_bytes());
        data.push(t.chain);
        Instruction {
            program_id: self.program,
            accounts: vec![
                AccountMeta::new(*payer, true),
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new(self.vault_address(owner, t.id), false),
                AccountMeta::new_readonly(system(), false),
            ],
            data,
        }
    }

    /// Opens a vault holding `amount`, paid for by a separate sponsor.
    pub fn open(&mut self, owner: &Keypair, terms: Terms, amount: u64) -> Vault {
        let sponsor = self.wallet();
        let ix = self.open_ix(&sponsor.pubkey(), &owner.pubkey(), &terms);
        self.send(&[ix], &[&sponsor, owner]).expect("vault opens");
        let key = self.vault_address(&owner.pubkey(), terms.id);
        let usdc = pda(
            &[key.as_ref(), token_program().as_ref(), self.usdc.as_ref()],
            &addr("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
        );
        self.set_token(usdc, self.usdc, key, amount);
        Vault { key, usdc, terms }
    }

    pub fn spend_ix(&self, owner: &Address, vault: &Vault, to: &Address, amount: u64) -> Instruction {
        let mut data = vec![1u8];
        data.extend(amount.to_le_bytes());
        Instruction {
            program_id: self.program,
            accounts: vec![
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(vault.key, false),
                AccountMeta::new(vault.usdc, false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new(*to, false),
                AccountMeta::new_readonly(token_program(), false),
            ],
            data,
        }
    }

    /// Accounts: 0 is the approver, then Circle's 18 accounts start at 1.
    pub fn return_ix(
        &self,
        vault: &Vault,
        approver: Option<&Address>,
        caller: &Address,
        message: &Address,
        fee: u64,
    ) -> Instruction {
        let circle = circle();
        let transmitter = transmitter();
        let chain = vault.terms.chain.to_string();
        let c = |seeds: &[&[u8]]| pda(seeds, &circle);
        let mut data = vec![2u8];
        data.extend(fee.to_le_bytes());
        let read = |key| AccountMeta::new_readonly(key, false);
        let write = |key| AccountMeta::new(key, false);
        Instruction {
            program_id: self.program,
            accounts: vec![
                approver.map_or(read(system()), |key| AccountMeta::new_readonly(*key, true)),
                read(vault.key),
                AccountMeta::new(*caller, true),
                read(c(&[b"sender_authority"])),
                write(vault.usdc),
                read(c(&[b"denylist_account", vault.key.as_ref()])),
                write(pda(&[b"message_transmitter"], &transmitter)),
                read(c(&[b"token_messenger"])),
                read(c(&[b"remote_token_messenger", chain.as_bytes()])),
                read(c(&[b"token_minter"])),
                write(c(&[b"local_token", self.usdc.as_ref()])),
                write(self.usdc),
                AccountMeta::new(*message, true),
                read(transmitter),
                read(circle),
                read(token_program()),
                read(system()),
                read(c(&[b"__event_authority"])),
                read(circle),
            ],
            data,
        }
    }

    /// A stranger returns a vault. Gives back what Circle recorded.
    pub fn return_by_stranger(&mut self, vault: &Vault, fee: u64) -> Result<Burn, TransactionError> {
        let (stranger, message) = (self.wallet(), Keypair::new());
        let ix = self.return_ix(vault, None, &stranger.pubkey(), &message.pubkey(), fee);
        self.send(&[ix], &[&stranger, &message])?;
        Ok(self.burn(&message.pubkey()))
    }

    /// Decodes Circle's message from its published V2 layout.
    pub fn burn(&self, message: &Address) -> Burn {
        let account = self.svm.get_account(message).expect("Circle recorded a message");
        assert_eq!(account.owner, transmitter());
        let len = u32::from_le_bytes(account.data[48..52].try_into().unwrap()) as usize;
        let m = &account.data[52..52 + len];
        let body = &m[148..];
        let word = |b: &[u8], at: usize| -> [u8; 32] { b[at..at + 32].try_into().unwrap() };
        let number = |at: usize| {
            assert_eq!(body[at..at + 24], [0; 24]);
            u64::from_be_bytes(body[at + 24..at + 32].try_into().unwrap())
        };
        let short = |at: usize| u32::from_be_bytes(m[at..at + 4].try_into().unwrap());
        Burn {
            chain: short(8),
            destination_caller: word(m, 108),
            finality: short(140),
            token: word(body, 4),
            recipient: word(body, 36),
            amount: number(68),
            sender: word(body, 100),
            max_fee: number(132),
            hook: body[228..].to_vec(),
        }
    }

    /// What Circle must record for a return, written out from the plan.
    pub fn expected_burn(&self, vault: &Vault, amount: u64, fee: u64) -> Burn {
        let mut recipient = [0u8; 32];
        recipient[12..].copy_from_slice(&vault.terms.home);
        let mut hook = b"cctp-forward".to_vec();
        hook.resize(32, 0);
        Burn {
            chain: vault.terms.chain as u32,
            token: self.usdc.to_bytes(),
            recipient,
            amount,
            max_fee: fee,
            sender: vault.key.to_bytes(),
            destination_caller: [0; 32],
            finality: 2000,
            hook,
        }
    }
}

/// Runs a test against the devnet copy and the mainnet copy.
#[macro_export]
macro_rules! on_both {
    ($($name:ident => $body:expr;)+) => {$(
        mod $name {
            use super::*;
            fn check(net: Net) { let run: fn(World) = $body; run(World::new(net)); }
            #[test] fn devnet() { check(Net::Devnet) }
            #[test] fn mainnet() { check(Net::Mainnet) }
        }
    )+};
}
