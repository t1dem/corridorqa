"use client";

import { isAddress, zeroAddress } from "viem";
import { CELO_CHAIN_ID } from "./celo-config";

export type BrowserWallet = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

const CELO_CHAIN_HEX = `0x${CELO_CHAIN_ID.toString(16)}`;
const CELO_CHAIN_PARAMETERS = {
  chainId: CELO_CHAIN_HEX,
  chainName: "Celo Mainnet",
  nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
  rpcUrls: ["https://forno.celo.org"],
  blockExplorerUrls: ["https://celoscan.io"],
} as const;

function walletErrorCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  const nested = (error as { data?: { originalError?: { code?: unknown } } }).data?.originalError?.code;
  const code = typeof direct === "number" || typeof direct === "string" ? direct : nested;
  const parsed = typeof code === "string" ? Number(code) : code;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function celoSwitchError(error: unknown): Error {
  return new Error(walletErrorCode(error) === 4001
    ? "Wallet chain switch was rejected."
    : "Could not switch the wallet to Celo Mainnet.");
}

async function readBrowserWalletChain(wallet: BrowserWallet): Promise<number> {
  const value = await wallet.request({ method: "eth_chainId" });
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new Error("The wallet did not report its chain.");
  }
  return Number.parseInt(value, 16);
}

export async function ensureBrowserWalletOnCelo(wallet: BrowserWallet): Promise<void> {
  if (await readBrowserWalletChain(wallet) === CELO_CHAIN_ID) return;
  const switchChain = () => wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CELO_CHAIN_HEX }] });
  try {
    await switchChain();
  } catch (error) {
    if (walletErrorCode(error) !== 4902) throw celoSwitchError(error);
    try {
      await wallet.request({ method: "wallet_addEthereumChain", params: [CELO_CHAIN_PARAMETERS] });
    } catch (addError) {
      throw new Error(walletErrorCode(addError) === 4001
        ? "Wallet chain switch was rejected."
        : "Could not add Celo Mainnet to the wallet.");
    }
    // EIP-3085 leaves chain selection up to the wallet after adding a chain.
    if (await readBrowserWalletChain(wallet) === CELO_CHAIN_ID) return;
    try {
      await switchChain();
    } catch (switchError) {
      throw celoSwitchError(switchError);
    }
  }
  if (await readBrowserWalletChain(wallet) !== CELO_CHAIN_ID) {
    throw new Error("Switch your wallet to Celo Mainnet and try again.");
  }
}

export async function connectBrowserWallet() {
  const wallet = typeof window === "undefined"
    ? undefined
    : (window as Window & { ethereum?: BrowserWallet }).ethereum;
  if (!wallet || typeof wallet.request !== "function") {
    throw new Error("No browser wallet found.");
  }
  const accounts = await wallet.request({ method: "eth_requestAccounts" });
  const account: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
  if (typeof account !== "string" || !isAddress(account, { strict: false }) || account === zeroAddress) {
    throw new Error("The wallet did not return a valid EVM account.");
  }
  await ensureBrowserWalletOnCelo(wallet);
  return account;
}
