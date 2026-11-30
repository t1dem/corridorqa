import {
  ENTRY_POINT_ADDRESSES,
  ERC_8021_MARKER,
  INTENT_EXECUTED_TOPIC,
  ORCHESTRATOR_ADDRESSES,
  ORCHESTRATOR_SELECTORS,
  USER_OPERATION_EVENT_TOPIC,
  fromDataSuffix,
  type DecodedSuffix,
  type TxHash,
  type VerifyTxArgs,
} from "@celo/attribution-tags";
import { TransactionReceiptNotFoundError, decodeAbiParameters, parseAbiParameters, type Hex } from "viem";

const HANDLE_OPS_V06_SELECTOR = "0x1fad948c";
const HANDLE_OPS_V07_SELECTOR = "0x765e827f";
const HANDLE_OPS_V06_PARAMS = parseAbiParameters(
  "(address sender, uint256 nonce, bytes initCode, bytes callData, uint256 callGasLimit, uint256 verificationGasLimit, uint256 preVerificationGas, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, bytes paymasterAndData, bytes signature)[] ops, address beneficiary",
);
const HANDLE_OPS_V07_PARAMS = parseAbiParameters(
  "(address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary",
);
const EXECUTE_PARAMS = parseAbiParameters("bytes encodedIntent");
const EXECUTE_BATCH_PARAMS = parseAbiParameters("bytes[] encodedIntents");
const INTENT_PARAMS = parseAbiParameters(
  "(address eoa, bytes executionData, uint256 nonce, address payer, address paymentToken, uint256 paymentMaxAmount, uint256 combinedGas, bytes[] encodedPreCalls, bytes[] encodedFundTransfers, address settler, uint256 expiry, bool isMultichain, address funder, bytes funderSignature, bytes settlerContext, uint256 paymentAmount, address paymentRecipient, bytes signature, bytes paymentSignature, address supportedAccountImplementation)",
);
const INTENT_CALLS_PARAMS = parseAbiParameters("(address to, uint256 value, bytes data)[]");

type DecodedUserOp = {
  sender: `0x${string}`;
  nonce: bigint;
  attribution: DecodedSuffix | null;
};

type DecodedIntent = DecodedUserOp;

type ExecutionCredit = {
  sender: `0x${string}`;
  attribution: DecodedSuffix | null;
};

const MARKER_HEX = ERC_8021_MARKER.slice(2).toLowerCase();

function calldataTail(input: Hex): Hex {
  return `0x${input.slice(10)}` as Hex;
}

function fromEmbeddedSuffix(data: Hex): DecodedSuffix | null {
  const direct = fromDataSuffix(data);
  if (direct) return direct;
  const hex = data.toLowerCase();
  let at = hex.indexOf(MARKER_HEX, 2);
  while (at !== -1) {
    const end = at + MARKER_HEX.length;
    if (end % 2 === 0) {
      const decoded = fromDataSuffix(hex.slice(0, end) as Hex);
      if (decoded) return decoded;
    }
    at = hex.indexOf(MARKER_HEX, at + 1);
  }
  return null;
}

function decodeUserOps(input: Hex): DecodedUserOp[] | null {
  const selector = input.slice(0, 10).toLowerCase();
  const params = selector === HANDLE_OPS_V06_SELECTOR
    ? HANDLE_OPS_V06_PARAMS
    : selector === HANDLE_OPS_V07_SELECTOR
      ? HANDLE_OPS_V07_PARAMS
      : null;
  if (!params) return null;
  try {
    const [ops] = decodeAbiParameters(params, calldataTail(input));
    return ops.map((op) => ({
      sender: op.sender,
      nonce: op.nonce,
      attribution: fromEmbeddedSuffix(op.callData),
    }));
  } catch {
    return null;
  }
}

function fromEncodedIntent(encoded: Hex): DecodedIntent {
  const [intent] = decodeAbiParameters(INTENT_PARAMS, encoded);
  let attribution: DecodedSuffix | null = null;
  if (intent.executionData !== "0x") {
    const [calls] = decodeAbiParameters(INTENT_CALLS_PARAMS, intent.executionData);
    for (let i = calls.length - 1; i >= 0 && !attribution; i--) {
      attribution = fromEmbeddedSuffix(calls[i].data);
    }
  }
  return { sender: intent.eoa, nonce: intent.nonce, attribution };
}

function decodeIntents(input: Hex): DecodedIntent[] | null {
  const selector = input.slice(0, 10).toLowerCase();
  try {
    if (selector === ORCHESTRATOR_SELECTORS.execute.toLowerCase()) {
      const [encoded] = decodeAbiParameters(EXECUTE_PARAMS, calldataTail(input));
      return [fromEncodedIntent(encoded)];
    }
    if (selector === ORCHESTRATOR_SELECTORS.executeBatch.toLowerCase()) {
      const [encoded] = decodeAbiParameters(EXECUTE_BATCH_PARAMS, calldataTail(input));
      return encoded.map(fromEncodedIntent);
    }
    return null;
  } catch {
    return null;
  }
}

function succeeded(status: unknown): boolean {
  return status === "success" || status === "0x1" || status === 1 || status === 1n;
}

function knownTarget(
  to: string | null | undefined,
  defaults: { readonly [key: string]: string },
  extra?: readonly string[],
): string | null {
  if (typeof to !== "string") return null;
  const lower = to.toLowerCase();
  const known = [...Object.values(defaults), ...extra ?? []];
  return known.some((address) => address.toLowerCase() === lower) ? lower : null;
}

function unverified(op: DecodedUserOp): ExecutionCredit {
  return { sender: op.sender, attribution: null };
}

async function executedUserOps(
  args: VerifyTxArgs,
  toAddress: string | null | undefined,
  input: Hex,
): Promise<ExecutionCredit[] | null> {
  const to = knownTarget(toAddress, ENTRY_POINT_ADDRESSES, args.entryPoints);
  if (!to) return null;
  const ops = decodeUserOps(input);
  if (!ops) return null;
  const receipt = await args.client.getTransactionReceipt?.({ hash: args.hash });
  const logs = receipt && succeeded(receipt.status) ? receipt.logs ?? [] : [];
  const events: Array<{ sender: `0x${string}`; nonce: bigint; ok: boolean }> = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== to) continue;
    if (log.topics[0]?.toLowerCase() !== USER_OPERATION_EVENT_TOPIC.toLowerCase()) continue;
    const sender = log.topics[2];
    const data = log.data.slice(2);
    if (!sender || data.length < 128) return ops.map(unverified);
    events.push({
      sender: `0x${sender.slice(-40)}`.toLowerCase() as `0x${string}`,
      nonce: BigInt(`0x${data.slice(0, 64)}`),
      ok: BigInt(`0x${data.slice(64, 128)}`) !== 0n,
    });
  }
  const paired = events.length === ops.length && ops.every(
    (op, i) => events[i].sender === op.sender.toLowerCase() && events[i].nonce === op.nonce,
  );
  if (!paired) return ops.map(unverified);
  return ops.map((op, i) => ({
    sender: op.sender,
    attribution: events[i].ok ? op.attribution : null,
  }));
}

async function executedIntents(
  args: VerifyTxArgs,
  toAddress: string | null | undefined,
  input: Hex,
): Promise<ExecutionCredit[] | null> {
  const to = knownTarget(toAddress, ORCHESTRATOR_ADDRESSES, args.orchestrators);
  if (!to) return null;
  const intents = decodeIntents(input);
  if (!intents) return null;
  const receipt = await args.client.getTransactionReceipt?.({ hash: args.hash });
  const logs = receipt && succeeded(receipt.status) ? receipt.logs ?? [] : [];
  const executed = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== to) continue;
    const [topic0, eoa, nonce] = log.topics;
    if (topic0?.toLowerCase() !== INTENT_EXECUTED_TOPIC.toLowerCase()) continue;
    if (!eoa || !nonce) continue;
    const data = log.data.slice(2);
    const ok = data.length >= 128 && BigInt(`0x${data.slice(0, 64)}`) !== 0n && data.slice(64, 72) === "00000000";
    executed.push({
      eoa: `0x${eoa.slice(-40)}`.toLowerCase(),
      nonce: BigInt(nonce),
      ok,
    });
  }
  const results: boolean[] = [];
  let next = 0;
  let complete = true;
  for (const intent of intents) {
    const sender = intent.sender.toLowerCase();
    let at = -1;
    for (let k = next; k < executed.length; k++) {
      if (executed[k].eoa === sender && executed[k].nonce === intent.nonce) {
        at = k;
        break;
      }
    }
    if (at === -1) {
      complete = false;
      break;
    }
    results.push(executed[at].ok);
    next = at + 1;
  }
  return intents.map((intent, i) => ({
    sender: intent.sender,
    attribution: complete && results[i] ? intent.attribution : null,
  }));
}

function firstCredited(entries: ExecutionCredit[]): DecodedSuffix | null {
  for (const entry of entries) {
    if (entry.attribution) return { ...entry.attribution, sender: entry.sender };
  }
  return null;
}

function isWrapperCall(args: VerifyTxArgs, toAddress: string | null | undefined, input: Hex): boolean {
  const selector = input.slice(0, 10).toLowerCase();
  if (knownTarget(toAddress, ENTRY_POINT_ADDRESSES, args.entryPoints)) {
    return selector === HANDLE_OPS_V06_SELECTOR || selector === HANDLE_OPS_V07_SELECTOR;
  }
  if (knownTarget(toAddress, ORCHESTRATOR_ADDRESSES, args.orchestrators)) {
    return Object.values(ORCHESTRATOR_SELECTORS).some((known) => known.toLowerCase() === selector);
  }
  return false;
}

/** Like verifyTx, but RPC failures propagate instead of becoming a false untagged result. */
export async function verifyAttributionTx(args: VerifyTxArgs): Promise<DecodedSuffix | null> {
  const tx = await args.client.getTransaction({ hash: args.hash });
  if (!tx?.input) return null;
  const input = tx.input as Hex;
  const ops = await executedUserOps(args, tx.to, input);
  if (ops) return firstCredited(ops);
  const intents = await executedIntents(args, tx.to, input);
  if (intents) return firstCredited(intents);
  if (isWrapperCall(args, tx.to, input)) return null;
  return fromDataSuffix(input);
}

type VerificationClient = {
  getTransaction: VerifyTxArgs["client"]["getTransaction"];
  getTransactionReceipt: NonNullable<VerifyTxArgs["client"]["getTransactionReceipt"]>;
};

export async function verifyConfirmedAttributionTx(client: VerificationClient, hash: TxHash): Promise<DecodedSuffix | null> {
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
  return receipt?.status === "success" ? verifyAttributionTx({ client, hash }) : null;
}
