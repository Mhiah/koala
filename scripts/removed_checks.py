#!/usr/bin/env python3
"""Breaks the vault one line at a time and confirms the tests notice.

Each entry removes or loosens one check, or corrupts one value sent to Circle.
The damaged program is built in a temporary copy and the devnet rule tests run
against it. A break that no test catches is reported and fails the run.
"|||" separates edits that belong to one break.
"""
import concurrent.futures as cf
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONTRACT = ROOT / "contracts" / "vault"
TESTS = ROOT / "tests" / "vault"

LIB, RULES = "src/lib.rs", "src/rules.rs"
BREAKS = [
    ("open without the owner's signature", LIB, "    if !owner.is_signer() {\n", "    if false {\n"),
    ("open at any address", LIB, "if expected != *vault.key() {", "if false {"),
    ("reopen an existing vault", LIB, "if vault.data_len() != 0 {", "if false {"),
    ("open blocked by dust", LIB, "rent.saturating_sub(vault.lamports())", "rent - vault.lamports()"),
    ("accept a record owned by another program", LIB, "!account.is_owned_by(program_id) || ", ""),
    ("accept a record of the wrong size", LIB, " || account.data_len() != VAULT_LEN", ""),
    ("spend without a signature", LIB, "if !owner.is_signer() || *owner.key()", "if *owner.key()"),
    ("spend signed by anyone", LIB, "if !owner.is_signer() || *owner.key() != terms.owner {", "if !owner.is_signer() {"),
    ("spend zero", LIB, "if amount == 0 {", "if false {"),
    ("spend with another token", LIB, "if *mint.key() != USDC {", "if false {"),
    ("spend one unit less", LIB, "data[1..9].copy_from_slice(&amount.", "data[1..9].copy_from_slice(&(amount - 1)."),
    ("return another token", LIB, "if *circle[10].key() != USDC {", "if false {"),
    ("read a non-token account", LIB, "if token.len() < 72 {", "if false {"),
    ("early return without a signature", LIB, "approver.is_signer() && ", ""),
    ("early return signed by anyone", LIB, " && *approver.key() == terms.owner", ""),
    ("send to an empty address", LIB, "copy_from_slice(&terms.home)", "copy_from_slice(&[0u8; 20])"),
    ("always send to Base", LIB, "data[16] = terms.chain;", "data[16] = 6;"),
    ("leave money behind", LIB, "data[8..16].copy_from_slice(&balance.", "data[8..16].copy_from_slice(&(balance - 1)."),
    ("pay the cap, not the chosen fee", LIB, "copy_from_slice(&fee.", "copy_from_slice(&terms.fee_cap."),
    ("restrict who can complete delivery", LIB, "data[16] = terms.chain;", "data[16] = terms.chain; data[60] = 1;"),
    ("use fast finality", LIB, "STANDARD_FINALITY: u32 = 2000", "STANDARD_FINALITY: u32 = 1000"),
    ("omit the forwarding request", LIB, 'b"cctp-forward"', 'b"cctp-forwarx"'),
    ("accept an empty home", RULES, "if *home == [0u8; 20] {", "if false {"),
    ("accept any chain", RULES, "if chain != BASE && chain != ARBITRUM {", "if false {"),
    ("refuse Arbitrum", RULES, "if chain != BASE && chain != ARBITRUM {", "if chain != BASE {"),
    ("accept any date", RULES, "_ => return Err(Refusal::DateOutOfRange)", "_ => {}"),
    ("shortest wait off by one", RULES, "MIN_WAIT_SECONDS: i64 = 30 * 60", "MIN_WAIT_SECONDS: i64 = 30 * 60 - 1"),
    ("longest wait off by one", RULES, "90 * 24 * 60 * 60", "90 * 24 * 60 * 60 + 1"),
    ("accept any fee cap", RULES, "if fee_cap > FEE_CAP_CEILING {", "if false {"),
    ("fee cap off by one", RULES, "if fee_cap > FEE_CAP_CEILING {", "if fee_cap >= FEE_CAP_CEILING {"),
    ("return before the date", RULES, "if !owner_signed && now < return_at {", "if false {"),
    ("owner cannot return early", RULES, "if !owner_signed && now < return_at {", "if now < return_at {"),
    ("return date off by one", RULES, "now < return_at {", "now <= return_at {"),
    ("fee above the cap", RULES, "if fee > fee_cap {", "if false {"),
    ("fee equal to the cap refused", RULES, "if fee > fee_cap {", "if fee >= fee_cap {"),
    ("spend through a supplied token program", LIB,
     "to, _token_program]|||program_id: &TOKEN_PROGRAM,|||&[from, mint, to, vault],",
     "to, token_program]|||program_id: token_program.key(),|||&[from, mint, to, vault, token_program],"),
    ("open through a supplied system program", LIB,
     "vault, _system]|||&[payer, vault],|||program_id: &SYSTEM_PROGRAM,\n                accounts: &[AccountMeta::new(payer",
     "vault, system]|||&[payer, vault, system],|||program_id: system.key(),\n                accounts: &[AccountMeta::new(payer"),
    ("accept trailing data on a return", LIB, "Some((2, fee)) if fee.len() == 8", "Some((2, fee)) if fee.len() >= 8"),
    ("paying counts as approval", LIB, "let owner_signed = ", "let owner_signed = *circle[1].key() == terms.owner || "),
    ("large balances get stuck", RULES, "if balance <= fee {", "if balance <= fee || balance > 1_000_000_000 {"),
    ("return an empty vault", RULES, "if balance <= fee {", "if balance < fee {"),
]


def sh(cmd, **kw):
    return subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kw)


def attempt(entry, test_binary):
    name, file, old, new = entry
    with tempfile.TemporaryDirectory(prefix="koala-break-") as tmp:
        copy = pathlib.Path(tmp) / "vault"
        shutil.copytree(CONTRACT, copy, ignore=shutil.ignore_patterns("target"))
        source = (copy / file).read_text()
        # Only the code above the unit tests counts, and it must match once.
        code = source.split("#[cfg(test)]")[0]
        for a, b in zip(old.split("|||"), new.split("|||"), strict=True):
            if code.count(a) != 1:
                return name, "BAD ENTRY", f"{a!r} matches {code.count(a)} times"
            source = source.replace(a, b, 1)
        (copy / file).write_text(source)
        out = pathlib.Path(tmp) / "out"
        build = sh(["cargo", "build-sbf", "--sbf-out-dir", str(out / "devnet"), "--",
                    "--target-dir", str(pathlib.Path(tmp) / "t"), "--locked", "--features", "devnet"], cwd=copy)
        if build.returncode:
            return name, "DID NOT BUILD", build.stdout[-600:]
        run = sh([test_binary, "devnet"], cwd=TESTS, env={**os.environ, "KOALA_BUILD": str(out)})
        failed = sorted({l.split()[1].split("::")[0] for l in run.stdout.splitlines() if l.startswith("test ") and l.endswith("FAILED")})
        return name, "caught" if failed else "SURVIVED", ", ".join(failed)


def main():
    built = sh(["cargo", "test", "--test", "rules", "--no-run", "--message-format=json"], cwd=TESTS)
    binary = next(m["executable"] for m in map(json.loads, (l for l in built.stdout.splitlines() if l.startswith("{")))
                  if m.get("executable") and m["target"]["name"] == "rules")
    control = sh([binary, "devnet"], cwd=TESTS)
    if control.returncode:
        sys.exit("the undamaged program does not pass, so this proves nothing")
    with cf.ThreadPoolExecutor(int(os.environ.get("JOBS", "3"))) as pool:
        results = list(pool.map(lambda b: attempt(b, binary), BREAKS))
    for name, verdict, detail in results:
        print(f"{verdict:14} {name}  [{detail}]")
    caught = sum(v == "caught" for _, v, _ in results)
    print(f"{caught} of {len(BREAKS)} deliberate breaks caught; undamaged control passed")
    sys.exit(caught != len(BREAKS))


if __name__ == "__main__":
    main()
