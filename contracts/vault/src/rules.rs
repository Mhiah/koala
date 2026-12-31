//! Every decision the vault makes about dates, fees and terms, as plain
//! functions with no blockchain code, so they can be proved for all inputs.

/// Shortest and longest time between opening a vault and its return date.
pub const MIN_WAIT_SECONDS: i64 = 30 * 60;
pub const MAX_WAIT_SECONDS: i64 = 90 * 24 * 60 * 60;
/// Most a vault may allow a return to cost: 0.20 USDC (6 decimals).
pub const FEE_CAP_CEILING: u64 = 200_000;

/// Circle's domain numbers for the chains money can go home to.
pub const ARBITRUM: u8 = 3;
pub const BASE: u8 = 6;

/// Why the vault said no. Codes start at 100 so they cannot be confused with
/// the token program's own small error numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Refusal {
    TooEarly = 100,
    NotAVault = 101,
    NotTheOwner = 102,
    VaultExists = 103,
    EmptyHome = 104,
    UnknownChain = 105,
    DateOutOfRange = 106,
    FeeCapTooHigh = 107,
    FeeAboveCap = 108,
    NothingToReturn = 109,
    ZeroAmount = 110,
    NotUsdc = 111,
    WrongAddress = 112,
}

pub fn check_terms(now: i64, return_at: i64, home: &[u8; 20], fee_cap: u64, chain: u8) -> Result<(), Refusal> {
    if *home == [0u8; 20] {
        return Err(Refusal::EmptyHome);
    }
    if chain != BASE && chain != ARBITRUM {
        return Err(Refusal::UnknownChain);
    }
    match return_at.checked_sub(now) {
        Some(MIN_WAIT_SECONDS..=MAX_WAIT_SECONDS) => {}
        _ => return Err(Refusal::DateOutOfRange),
    }
    if fee_cap > FEE_CAP_CEILING {
        return Err(Refusal::FeeCapTooHigh);
    }
    Ok(())
}

/// Before the return date only the owner may send the money home. From the
/// return date on, anyone may.
pub fn check_return(
    now: i64,
    return_at: i64,
    owner_signed: bool,
    balance: u64,
    fee: u64,
    fee_cap: u64,
) -> Result<(), Refusal> {
    if !owner_signed && now < return_at {
        return Err(Refusal::TooEarly);
    }
    if fee > fee_cap {
        return Err(Refusal::FeeAboveCap);
    }
    if balance <= fee {
        return Err(Refusal::NothingToReturn);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;
    const HOME: [u8; 20] = [7; 20];

    fn terms(wait: i64, cap: u64, chain: u8) -> Result<(), Refusal> {
        check_terms(NOW, NOW + wait, &HOME, cap, chain)
    }

    #[test]
    fn return_date_limits() {
        assert_eq!(terms(1_799, 0, 6), Err(Refusal::DateOutOfRange));
        assert_eq!(terms(1_800, 0, 6), Ok(()));
        assert_eq!(terms(1_801, 0, 6), Ok(()));
        assert_eq!(terms(7_775_999, 0, 6), Ok(()));
        assert_eq!(terms(7_776_000, 0, 6), Ok(()));
        assert_eq!(terms(7_776_001, 0, 6), Err(Refusal::DateOutOfRange));
        let extreme = |at| check_terms(NOW, at, &HOME, 0, 6);
        assert_eq!(extreme(i64::MIN), Err(Refusal::DateOutOfRange));
        assert_eq!(extreme(i64::MAX), Err(Refusal::DateOutOfRange));
    }

    #[test]
    fn fee_cap_limit() {
        assert_eq!(terms(3_600, 199_999, 6), Ok(()));
        assert_eq!(terms(3_600, 200_000, 6), Ok(()));
        assert_eq!(terms(3_600, 200_001, 6), Err(Refusal::FeeCapTooHigh));
        assert_eq!(terms(3_600, u64::MAX, 6), Err(Refusal::FeeCapTooHigh));
    }

    #[test]
    fn only_base_and_arbitrum() {
        for chain in 0..=u8::MAX {
            let expected = if chain == 3 || chain == 6 { Ok(()) } else { Err(Refusal::UnknownChain) };
            assert_eq!(terms(3_600, 0, chain), expected, "chain {chain}");
        }
    }

    #[test]
    fn home_must_be_set() {
        let with = |home| check_terms(NOW, NOW + 3_600, &home, 0, 6);
        assert_eq!(with([0; 20]), Err(Refusal::EmptyHome));
        for i in 0..20 {
            let mut home = [0; 20];
            home[i] = 1;
            assert_eq!(with(home), Ok(()), "byte {i}");
        }
    }

    #[test]
    fn return_time_and_approval() {
        let at = |now, owner| check_return(now, NOW, owner, 10, 1, 5);
        assert_eq!(at(NOW - 1, false), Err(Refusal::TooEarly));
        assert_eq!(at(NOW, false), Ok(()));
        assert_eq!(at(NOW + 1, false), Ok(()));
        assert_eq!(at(NOW - 1, true), Ok(()));
    }

    #[test]
    fn return_fee_and_balance() {
        let with = |balance, fee| check_return(NOW, NOW, false, balance, fee, 5);
        assert_eq!(with(10, 4), Ok(()));
        assert_eq!(with(10, 5), Ok(()));
        assert_eq!(with(10, 6), Err(Refusal::FeeAboveCap));
        assert_eq!(with(5, 5), Err(Refusal::NothingToReturn));
        assert_eq!(with(6, 5), Ok(()));
        assert_eq!(with(0, 0), Err(Refusal::NothingToReturn));
        assert_eq!(with(1, 0), Ok(()));
    }
}

/// Proofs over every possible input, run with `cargo kani`.
#[cfg(kani)]
mod proofs {
    use super::*;

    #[kani::proof]
    fn nobody_but_the_owner_returns_early() {
        let (now, at): (i64, i64) = (kani::any(), kani::any());
        let owner: bool = kani::any();
        if check_return(now, at, owner, kani::any(), kani::any(), kani::any()).is_ok() {
            assert!(owner || now >= at);
        }
    }

    #[kani::proof]
    fn a_return_never_costs_more_than_the_cap_and_always_delivers_something() {
        let (balance, fee, cap): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        if check_return(kani::any(), kani::any(), kani::any(), balance, fee, cap).is_ok() {
            assert!(fee <= cap);
            assert!(balance.checked_sub(fee).unwrap() > 0);
        }
    }

    /// Liveness: once due, the rules never block a stranger from sending home
    /// any balance above the cap, at any fee the cap allows.
    #[kani::proof]
    fn once_due_anyone_can_return() {
        let (now, at): (i64, i64) = (kani::any(), kani::any());
        let (balance, fee, cap): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        kani::assume(now >= at && fee <= cap && balance > cap);
        assert!(check_return(now, at, false, balance, fee, cap).is_ok());
    }

    /// Every vault that can be opened becomes due, within 90 days.
    #[kani::proof]
    fn accepted_terms_are_within_limits() {
        let (now, at): (i64, i64) = (kani::any(), kani::any());
        let home: [u8; 20] = kani::any();
        let (cap, chain): (u64, u8) = (kani::any(), kani::any());
        if check_terms(now, at, &home, cap, chain).is_ok() {
            let wait = at as i128 - now as i128;
            assert!((1_800..=7_776_000).contains(&wait));
            assert!(cap <= 200_000);
            assert!(chain == 3 || chain == 6);
            assert!(home.iter().any(|b| *b != 0));
        }
    }
}
