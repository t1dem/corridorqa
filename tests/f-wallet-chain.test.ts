import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureBrowserWalletOnCelo, type BrowserWallet } from "../src/lib/browser-wallet";

test("wallet chain check adds Celo when the wallet does not know it", async () => {
  let chainId = 1;
  const calls: string[] = [];
  const wallet: BrowserWallet = {
    request: async ({ method, params }) => {
      calls.push(method);
      if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
      if (method === "wallet_switchEthereumChain") throw Object.assign(new Error("Unknown chain"), { code: 4902 });
      if (method === "wallet_addEthereumChain") {
        assert.deepEqual(params, [{
          chainId: "0xa4ec",
          chainName: "Celo Mainnet",
          nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
          rpcUrls: ["https://forno.celo.org"],
          blockExplorerUrls: ["https://celoscan.io"],
        }]);
        chainId = 42220;
        return null;
      }
      throw new Error(`Unexpected wallet method ${method}`);
    },
  };

  await ensureBrowserWalletOnCelo(wallet);
  assert.deepEqual(calls, ["eth_chainId", "wallet_switchEthereumChain", "wallet_addEthereumChain", "eth_chainId"]);
});

test("wallet chain rejection is readable and does not retry in a loop", async () => {
  let switches = 0;
  const wallet: BrowserWallet = {
    request: async ({ method }) => {
      if (method === "eth_chainId") return "0x1";
      if (method === "wallet_switchEthereumChain") {
        switches++;
        throw Object.assign(new Error("User rejected"), { code: 4001 });
      }
      throw new Error(`Unexpected wallet method ${method}`);
    },
  };

  await assert.rejects(ensureBrowserWalletOnCelo(wallet), /Wallet chain switch was rejected\./);
  assert.equal(switches, 1);
});

test("wallet chain check switches to Celo when adding it leaves the old chain active", async () => {
  let chainId = "0x1";
  let added = false;
  const calls: string[] = [];
  const wallet: BrowserWallet = {
    request: async ({ method, params }) => {
      calls.push(method);
      if (method === "eth_chainId") return chainId;
      if (method === "wallet_addEthereumChain") {
        added = true;
        return null;
      }
      assert.equal(method, "wallet_switchEthereumChain");
      assert.deepEqual(params, [{ chainId: "0xa4ec" }]);
      if (!added) throw Object.assign(new Error("Unknown chain"), { code: 4902 });
      chainId = "0xa4ec";
      return null;
    },
  };

  await ensureBrowserWalletOnCelo(wallet);
  assert.deepEqual(calls, [
    "eth_chainId", "wallet_switchEthereumChain", "wallet_addEthereumChain",
    "eth_chainId", "wallet_switchEthereumChain", "eth_chainId",
  ]);
});
