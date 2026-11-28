import { useCallback, useEffect, useState } from "react";
import { BrowserProvider, Signer } from "ethers";
import { CHAIN_HEX, CHAIN_ID, CHAIN_NAME, RPC_URL, formatAvax, readProvider } from "../config";

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
      on?: (event: string, listener: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
    };
  }
}

export interface WalletState {
  account: string | null;
  balance: string;
  chainId: number | null;
  signer: Signer | null;
  connecting: boolean;
  error: string | null;
  connect: () => Promise<void>;
  refreshBalance: () => Promise<void>;
}

export function useWallet(): WalletState {
  const [account, setAccount] = useState<string | null>(null);
  const [balance, setBalance] = useState<string>("0");
  const [chainId, setChainId] = useState<number | null>(null);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshBalance = useCallback(async (targetAddr?: string) => {
    const addr = targetAddr || account;
    if (!addr) return;
    try {
      const bal = await readProvider.getBalance(addr);
      setBalance(formatAvax(bal));
    } catch {
      // Ignore transient RPC read errors
    }
  }, [account]);

  const ensureFujiNetwork = async () => {
    if (!window.ethereum) return;
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: CHAIN_HEX }]
      });
    } catch (switchError: unknown) {
      const err = switchError as { code?: number };
      if (err.code === 4902) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: CHAIN_HEX,
              chainName: CHAIN_NAME,
              nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 },
              rpcUrls: [RPC_URL],
              ...(CHAIN_ID === 43113 ? { blockExplorerUrls: ["https://testnet.snowtrace.io"] } : {})
            }
          ]
        });
      } else {
        throw switchError;
      }
    }
  };

  const syncWallet = useCallback(async () => {
    if (!window.ethereum) return;
    const provider = new BrowserProvider(window.ethereum);
    const accounts = (await window.ethereum.request({ method: "eth_accounts" })) as string[];
    if (!accounts || accounts.length === 0) {
      setAccount(null);
      setSigner(null);
      setBalance("0");
      return;
    }
    const net = await provider.getNetwork();
    setChainId(Number(net.chainId));
    const s = await provider.getSigner();
    const addr = await s.getAddress();
    setAccount(addr);
    setSigner(s);
    await refreshBalance(addr);
  }, [refreshBalance]);

  const connect = useCallback(async () => {
    if (!window.ethereum) {
      setError("No EVM wallet detected. Install MetaMask or Core Wallet.");
      return;
    }
    setConnecting(true);
    setError(null);
    try {
      await window.ethereum.request({ method: "eth_requestAccounts" });
      await ensureFujiNetwork();
      await syncWallet();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to connect wallet";
      setError(message);
    } finally {
      setConnecting(false);
    }
  }, [syncWallet]);

  useEffect(() => {
    syncWallet().catch(() => {});
    if (!window.ethereum?.on) return;

    const handleAccountsChanged = () => {
      syncWallet().catch(() => {});
    };
    const handleChainChanged = () => {
      syncWallet().catch(() => {});
    };

    window.ethereum.on("accountsChanged", handleAccountsChanged);
    window.ethereum.on("chainChanged", handleChainChanged);
    return () => {
      window.ethereum?.removeListener?.("accountsChanged", handleAccountsChanged);
      window.ethereum?.removeListener?.("chainChanged", handleChainChanged);
    };
  }, [syncWallet]);

  useEffect(() => {
    if (!account) return;
    const timer = setInterval(() => {
      refreshBalance(account);
    }, 10000);
    return () => clearInterval(timer);
  }, [account, refreshBalance]);

  return {
    account,
    balance,
    chainId,
    signer: chainId === CHAIN_ID ? signer : null,
    connecting,
    error,
    connect,
    refreshBalance: () => refreshBalance()
  };
}
