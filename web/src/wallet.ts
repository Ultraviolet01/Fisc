// The browser wallet, checked before every signature. The wallet remembers a site's permission
// per network and per account, and greys out Confirm when the one in use was never connected.
// So Fisc asks again first: it is silent when nothing changed, and a normal connect prompt if it did.

type Failed = { error?: { message?: string } };
export interface WalletApi {
  isConnected: () => Promise<{ isConnected: boolean } & Failed>;
  getNetwork: () => Promise<{ network: string; networkPassphrase: string } & Failed>;
  requestAccess: () => Promise<{ address: string } & Failed>;
  signTransaction: (xdr: string, opts?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress: string } & Failed>;
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export async function connectWallet(api: WalletApi, passphrase: string) {
  if (!(await api.isConnected()).isConnected) throw new Error("No Stellar wallet found in this browser. Install Varial (formerly Freighter)");
  const access = async () => {
    const net = await api.getNetwork();
    if (net.error) throw new Error(net.error.message ?? "The wallet did not say which network it is on");
    if (net.networkPassphrase !== passphrase) throw new Error("Your wallet is on another network. Switch it to Testnet, then try again");
    const a = await api.requestAccess();
    if (a.error) throw new Error(a.error.message ?? "The wallet refused access");
    if (!a.address) throw new Error("The wallet gave no account. Unlock it, then try again");
    return a.address;
  };
  const address = await access();
  return {
    address,
    signTransaction: async (xdr: string, opts?: { address?: string }) => {
      const now = await access();
      if (now !== address) throw new Error(`Your wallet is now on account ${short(now)}, but you connected with ${short(address)}. Switch back in the wallet, then try again`);
      const r = await api.signTransaction(xdr, { networkPassphrase: passphrase, address: opts?.address ?? address });
      if (r.error) throw new Error(r.error.message ?? "The wallet did not sign");
      return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
    },
  };
}
