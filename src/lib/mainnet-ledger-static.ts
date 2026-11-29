import committedLedgerJson from "../../data/mainnet-ledger.json";
import { mainnetLedgerSchema, type MainnetLedger } from "./mainnet-ledger-core";

export function readCommittedMainnetLedger(): MainnetLedger {
  return mainnetLedgerSchema.parse(committedLedgerJson);
}
