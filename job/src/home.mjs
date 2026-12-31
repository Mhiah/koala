// Checks and completes deliveries on Base and Arbitrum. The job's wallet needs
// only USDC there: Circle's Paymaster takes the gas in USDC.
import { createPublicClient, encodePacked, erc20Abi, hexToBigInt, http, maxUint256, parseAbi, parseEventLogs } from "viem";
import { createBundlerClient, getUserOperationHash, toSimple7702SmartAccount } from "viem/account-abstraction";

const TRANSMITTER_ABI = parseAbi([
  "function usedNonces(bytes32 nonce) view returns (uint256)",
  "function receiveMessage(bytes message, bytes attestation) returns (bool)",
]);
const TOKEN_ABI = parseAbi([
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function nonces(address) view returns (uint256)",
]);
/** The most one delivery may cost: 0.40 USDC. */
const GAS_LIMIT_USDC = 400_000n;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export function homeSide({ net, wallet }) {
  const client = (domain) => createPublicClient({ chain: net.homes[domain].chain, transport: http(net.homes[domain].rpc) });

  const received = async (domain, nonce) =>
    (await client(domain).readContract({ address: net.transmitter, abi: TRANSMITTER_ABI, functionName: "usedNonces", args: [nonce] })) !== 0n;

  const bundlerUrl = (domain) => http(`https://public.pimlico.io/v2/${net.homes[domain].chain.id}/rpc`);

  /**
   * Sends calls from the job's wallet and returns the transaction hash. `saveId`
   * is given the operation's ID before it is sent, for `lookUp` after a restart.
   */
  async function send(domain, calls, saveId = () => {}) {
    const c = client(domain);
    const { chain, usdc } = net.homes[domain];
    const account = await toSimple7702SmartAccount({ client: c, owner: wallet });
    const paymaster = { async getPaymasterData() {
      const read = (functionName, args) => c.readContract({ address: usdc, abi: TOKEN_ABI, functionName, args });
      const [name, version, nonce] = await Promise.all([read("name"), read("version"), read("nonces", [wallet.address])]);
      const signature = await account.signTypedData({
        types: { Permit: [
          { name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" },
          { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
        ] },
        primaryType: "Permit",
        domain: { name, version, chainId: chain.id, verifyingContract: usdc },
        message: { owner: wallet.address, spender: net.paymaster, value: GAS_LIMIT_USDC, nonce, deadline: maxUint256 },
      });
      return {
        paymaster: net.paymaster, paymasterVerificationGasLimit: 200_000n, paymasterPostOpGasLimit: 35_000n, isFinal: true,
        paymasterData: encodePacked(["uint8", "address", "uint256", "bytes"], [0, usdc, GAS_LIMIT_USDC, signature]),
      };
    } };
    const bundler = createBundlerClient({
      account, client: c, paymaster, transport: bundlerUrl(domain),
      userOperation: { async estimateFeesPerGas({ bundlerClient }) {
        const { standard } = await bundlerClient.request({ method: "pimlico_getUserOperationGasPrice" });
        return { maxFeePerGas: hexToBigInt(standard.maxFeePerGas), maxPriorityFeePerGas: hexToBigInt(standard.maxPriorityFeePerGas) };
      } },
    });
    const authorization = await wallet.signAuthorization({
      chainId: chain.id, contractAddress: account.authorization.address,
      nonce: await c.getTransactionCount({ address: wallet.address }),
    });
    const operation = await bundler.prepareUserOperation({ account, authorization, calls });
    operation.signature = await account.signUserOperation(operation);
    const { address: entryPointAddress, version: entryPointVersion } = account.entryPoint;
    saveId(getUserOperationHash({ chainId: chain.id, entryPointAddress, entryPointVersion, userOperation: operation }));
    const hash = await bundler.sendUserOperation({ ...operation, account });
    const { receipt, success } = await bundler.waitForUserOperationReceipt({ hash, timeout: 90_000 });
    if (!success) throw new Error(`the call failed in ${receipt.transactionHash}`);
    return receipt.transactionHash;
  }

  /** Null if the network has no record of this operation. */
  async function lookUp(domain, id) {
    const bundler = createBundlerClient({ client: client(domain), transport: bundlerUrl(domain) });
    try {
      const { receipt, success } = await bundler.getUserOperationReceipt({ hash: id });
      return { tx: receipt.transactionHash, success };
    } catch (error) {
      if (error.name === "UserOperationReceiptNotFoundError") return null;
      throw error;
    }
  }

  const usdcOf = (domain, address) => client(domain).readContract({ address: net.homes[domain].usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] });

  const gasOf = (domain, address) => client(domain).getBalance({ address });

  /** The USDC a finished transaction paid to `address`, or null if it paid none. */
  async function landed(domain, hash, address) {
    const c = client(domain), receipt = await c.getTransactionReceipt({ hash });
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const amount = receipt.status !== "success" ? 0n : parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
      .filter((l) => same(l.address, net.homes[domain].usdc) && same(l.args.to, address)).reduce((sum, l) => sum + l.args.value, 0n);
    if (!amount) return null;
    const { timestamp } = await c.getBlock({ blockNumber: receipt.blockNumber });
    return { amount: Number(amount), time: Number(timestamp) };
  }

  return {
    received,
    usdcOf,
    gasOf,
    landed,
    send,
    lookUp,
    async deliver(domain, message, attestation, nonce) {
      const tx = await send(domain, [
        { to: net.transmitter, abi: TRANSMITTER_ABI, functionName: "receiveMessage", args: [message, attestation] },
      ]);
      // Public nodes can lag a block or two behind the receipt.
      for (let i = 0; i < 5 && !(await received(domain, nonce)); i++) await pause(2000);
      return tx;
    },
  };
}
