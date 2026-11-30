import { verifyTx, type DecodedSuffix, type TxHash, type VerifyTxArgs } from "@celo/attribution-tags";
import { TransactionReceiptNotFoundError } from "viem";

/** Like verifyTx, but RPC failures propagate instead of becoming a false untagged result. */
export async function verifyAttributionTx(args: VerifyTxArgs): Promise<DecodedSuffix | null> {
  let upstreamError: unknown;
  const client: VerifyTxArgs["client"] = {
    getTransaction: async (request) => {
      try {
        return await args.client.getTransaction(request);
      } catch (error) {
        upstreamError ??= error;
        throw error;
      }
    },
  };
  const getTransactionReceipt = args.client.getTransactionReceipt;
  if (getTransactionReceipt) {
    client.getTransactionReceipt = async (request) => {
      try {
        return await getTransactionReceipt.call(args.client, request);
      } catch (error) {
        upstreamError ??= error;
        throw error;
      }
    };
  }

  const result = await verifyTx({ ...args, client });
  if (upstreamError) throw upstreamError;
  return result;
}

type VerificationClient = {
  getTransaction: VerifyTxArgs["client"]["getTransaction"];
  getTransactionReceipt: NonNullable<VerifyTxArgs["client"]["getTransactionReceipt"]>;
};

export type ConfirmedAttributionTx =
  | { status: "pending" }
  | { status: "final"; verification: DecodedSuffix | null };

export async function verifyConfirmedAttributionTx(client: VerificationClient, hash: TxHash): Promise<ConfirmedAttributionTx> {
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
  if (!receipt) return { status: "pending" };
  if (receipt.status !== "success") return { status: "final", verification: null };
  return { status: "final", verification: await verifyAttributionTx({ client, hash }) };
}
