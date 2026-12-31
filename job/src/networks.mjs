// The return job runs on the test networks only. `mainnet` is used by the one
// small real run in real-run.mjs, which a person starts.
import { arbitrumSepolia, base, baseSepolia } from "viem/chains";

export const devnet = {
  solanaRpc: "https://api.devnet.solana.com",
  genesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  circleApi: "https://iris-api-sandbox.circle.com/v2",
  program: "3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF",
  usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  // Circle's MessageTransmitterV2 and Paymaster share one address across EVM testnets.
  transmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
  messenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
  paymaster: "0x3BA9A96eE3eFf3A69E2B18886AcF52027EFF8966",
  // Keyed by Circle's domain number.
  homes: {
    6: { chain: baseSepolia, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", rpc: "https://sepolia.base.org" },
    3: { chain: arbitrumSepolia, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", rpc: "https://sepolia-rollup.arbitrum.io/rpc" },
  },
};

// Addresses from Circle's developer pages, checked against the contracts on Base.
export const mainnet = {
  solanaRpc: "https://api.mainnet-beta.solana.com",
  genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  circleApi: "https://iris-api.circle.com/v2",
  program: "3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF",
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  transmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
  messenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
  paymaster: "0x0578cFB241215b77442a541325d6A4E6dFE700Ec",
  homes: { 6: { chain: base, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", rpc: "https://mainnet.base.org" } },
};
