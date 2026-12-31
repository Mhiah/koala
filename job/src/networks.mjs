// Test networks only. Mainnet is added after the vault program is locked and
// real money is approved.
import { arbitrumSepolia, baseSepolia } from "viem/chains";

export const devnet = {
  solanaRpc: "https://api.devnet.solana.com",
  circleApi: "https://iris-api-sandbox.circle.com/v2",
  program: "3Ttj2zmcur8raLMKfUL2k68H4gJW8naHxgRDSViZP9FF",
  usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  // Circle's MessageTransmitterV2 and Paymaster share one address across EVM testnets.
  transmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
  paymaster: "0x3BA9A96eE3eFf3A69E2B18886AcF52027EFF8966",
  // Keyed by Circle's domain number.
  homes: {
    6: { chain: baseSepolia, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", rpc: "https://sepolia.base.org" },
    3: { chain: arbitrumSepolia, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", rpc: "https://sepolia-rollup.arbitrum.io/rpc" },
  },
};
