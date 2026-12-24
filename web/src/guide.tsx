// The site's guide pages (/how-it-works, /security, /docs) share one frame:
// the landing nav, a contents list that follows the scroll, and one readable column.

import { useEffect, useState } from "react";
import { APP, NAV, REPO, SiteNav, useReveal } from "./site";
import deployment from "../../deployments/testnet.json";

const tx = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const contract = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;
const short = (s: string) => `${s.slice(0, 8)}…`;

/** The id of the section heading nearest the top of the screen. */
function useScrollSpy(ids: string[]) {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    const onScroll = () => {
      let cur = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < 140) cur = id;
      }
      setActive(cur);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [ids.join(",")]);
  return active;
}

function GuidePage(props: { path: string; title: string; lead: string; sections: readonly (readonly [string, string])[]; children: React.ReactNode }) {
  useReveal(".docs-body > *");
  const active = useScrollSpy(props.sections.map(([id]) => id));
  useEffect(() => {
    document.title = `${props.title} · Fisc`;
  }, [props.title]);
  return (
    <div className="landing docs">
      <SiteNav current={props.path} />
      <div className="docs-wrap">
        <aside className="docs-toc">
          <span className="muted small">On this page</span>
          {props.sections.map(([id, title]) => (
            <a key={id} href={`#${id}`} className={active === id ? "on" : undefined}>
              {title}
            </a>
          ))}
        </aside>
        <main className="docs-body">
          <h1 className="serif">{props.title}</h1>
          <p className="lead">{props.lead}</p>
          {props.children}
          <div className="docs-next">
            <a className="btn primary lg" href={APP}>
              Open app
            </a>
            {NAV.filter(([href]) => href !== props.path).map(([href, label]) => (
              <a key={href} className="btn lg" href={href}>
                {label}
              </a>
            ))}
          </div>
        </main>
      </div>
      <footer className="l-foot">
        {NAV.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
        <a href={REPO}>Source on GitHub</a>
      </footer>
    </div>
  );
}

const Tx = ({ h }: { h: string }) => (
  <a className="mono" href={tx(h)} target="_blank" rel="noreferrer">
    {short(h)}
  </a>
);

// ------------------------------------------------------------ how it works

const HOW = [
  ["parts", "Three parts"],
  ["round", "The agent's round"],
  ["bill", "One bill, start to finish"],
  ["savings", "Idle cash on Blend"],
  ["council", "A council of owners"],
  ["chains", "USDC from other chains"],
  ["claude", "Where AI is used"],
] as const;

export function HowItWorks() {
  return (
    <GuidePage path="/how-it-works" title="How Fisc works" lead="Your money sits in a Soroban vault on Stellar. Fisc, the agent, pays the bills you listed. The vault checks every payment against your rules, so the agent cannot pay anything else." sections={HOW}>
      <h2 id="parts">Three parts</h2>
      <dl className="docs-dl">
        <dt>The vault</dt>
        <dd>
          A Soroban contract that holds the company's USDC, the list of bills, the approved payees and the limits. It is the only thing that can move money, and it refuses every payment that breaks a rule.
        </dd>
        <dt>The agent</dt>
        <dd>
          Fisc's key. It can call two functions that pay: <code>pay(bill_id)</code> for a listed bill, and <code>propose(bill_id, reason)</code> to hand a bill to you. It never names a payee or an amount: the vault reads both from your listing.
        </dd>
        <dt>You</dt>
        <dd>
          The owner: one wallet, or a council of owners who vote on chain. You list bills, approve payees, set limits, and decide what the agent hands you. A guardian key on Telegram can stop everything but never move money.
        </dd>
      </dl>

      <h2 id="round">The agent's round</h2>
      <p>On each round the agent reads the vault and, for every listed bill:</p>
      <ol>
        <li>Skips it if it isn't due (it may pay up to 3 days early).</li>
        <li>Runs its own checks: a payee name that looks like one you pay but goes to another account, an address that mimics one you pay, pressure text such as "new bank details", or an amount more than 25% above recent payments.</li>
        <li>Checks that this payee has been paid before, and that the bill is not a copy of another one. The first payment to a payee always comes to you.</li>
        <li>Pays it alone if it passes those and every vault rule. Otherwise it files a proposal, with the reason, for you to decide.</li>
        <li>Moves spare cash to savings, or brings it back when bills come due. This runs first, so cash coming back from Blend can pay this round's bills.</li>
      </ol>
      <p>
        <b>Deferred bills.</b> If a bill is offered early but paying it would take the vault below your cash buffer, the agent signs nothing and waits. A deposit or cash back from savings may cover it by the next round. Once the bill is due, it comes to you. Upcoming payments shows it as "Deferred: cash buffer" meanwhile.
      </p>
      <p>The agent's checks can only make it stricter. They turn a payment into a proposal, never the other way round.</p>

      <h2 id="bill">One bill, start to finish</h2>
      <p>From the live testnet demo, where five bills were listed:</p>
      <table className="docs-table">
        <thead>
          <tr><th>Bill</th><th>What happened</th><th>Transaction</th></tr>
        </thead>
        <tbody>
          <tr><td>Northwind Hosting, 1,240</td><td>Paid alone: inside every rule</td><td><Tx h="554a215f42f86d3e1098169cc0035800a47d5097916fc3d75225b595786f4866" /></td></tr>
          <tr><td>Atlas Cloud, 2,600</td><td>Proposed: over the 2,000 per-payment cap. The council approved it 2 of 3 and the vault paid.</td><td><Tx h="1bcd53ffd54a59e8ab4681044531d6d7ca9ea3b3af6a0dd11da04155228163fa" /></td></tr>
          <tr><td>Harbor Office Lease, 900</td><td>Proposed: payee not yet approved</td><td><Tx h="0181b0754987d9a1eae176687eb47302674596374537391ed6a9b262aca05fde" /></td></tr>
          <tr><td>"Northw1nd Hosting new bank details"</td><td>Proposed as a lookalike, then rejected and the account blocked by the guardian</td><td><Tx h="51b9359fdc250a30de9cae8211e980670fb39bfe95a5ad208c2cc3fd190b0eab" /></td></tr>
          <tr><td>Northwind domain renewal</td><td>Nothing: not due for a month</td><td></td></tr>
        </tbody>
      </table>

      <h2 id="savings">Idle cash on Blend</h2>
      <p>
        Cash above what you need sits in Blend's lending pool on Stellar testnet, earning interest from borrowers. The agent can lend only the <b>spare</b> cash: the balance minus your cash buffer minus every bill due in the next 14 days. It can lend only to a target you allowed, and cash it recalls can only come back to the vault.
      </p>
      <p>
        On the lending vault, which holds Blend's test USDC because Blend's testnet pool lends only that token, the agent lent 1,020 USDC (<Tx h="85db1273d0c47041d7bcdef6aabf1d15e5fb22bcb4f970ed1ce77e8f864b427a" />); two minutes later it was worth 1,020.0004012. Then it took half back (<Tx h="a431c6c013e147c9df194711d472093b3f7404a96cc7010a3f4569d21d80cf83" />).
      </p>

      <h2 id="council">A council of owners</h2>
      <p>
        A company with several owners can make a council contract the vault's owner. A member proposes an action, the others approve or object on chain, and once enough approve, anyone runs it. Every proposal and every vote is a transaction, so the record shows who asked, who agreed and who refused.
      </p>
      <p>
        The demo vault is owned by a council of three (CEO, co-founder, accountant) that needs 2 approvals: <a className="mono" href={contract(deployment.owner)} target="_blank" rel="noreferrer">{short(deployment.owner)}</a>. In the app, a member's changes are filed as proposals instead of running at once.
      </p>

      <h2 id="chains">USDC from other chains</h2>
      <p>
        Circle's CCTP moves USDC by burning it on one chain and minting it on the other, with no bridge holding funds. On testnet Fisc moved Circle USDC between its USDC vault and Ethereum Sepolia, Arbitrum Sepolia and Base Sepolia, both ways (the demo vault holds Blend's test USDC, which CCTP does not carry). Fast mode lands in under a minute for a fee of about 0.01 to 0.013%. Today these transfers run from the agent's command line (<code>npm run cctp</code>); the agent does not start them on its own.
      </p>

      <h2 id="claude">Where AI is used</h2>
      <ul>
        <li><b>Reading invoices.</b> Claude turns a PDF, Word file, photo or text into a draft bill, up to ten files at a time. The invoice is treated as untrusted; a draft is held when the details "changed" or the text tries to instruct the reader.</li>
        <li><b>A second look before paying.</b> Claude reviews a payment against the payee's history. It can only hold a payment for you, never approve one, and any error holds it.</li>
      </ul>
      <p>The model never signs anything. Both are built and tested, but not yet run against the live model.</p>
    </GuidePage>
  );
}

// ------------------------------------------------------------ security

const SEC = [
  ["line", "The line Fisc can't cross"],
  ["keys", "Three keys, three powers"],
  ["expiry", "The agent's key expires"],
  ["attacks", "Attacks we ran"],
  ["limits", "What this does not cover"],
] as const;

export function Security() {
  return (
    <GuidePage path="/security" title="Security" lead="The rules live in the vault contract, not in the agent. A stolen agent key gets the same answer the agent does: only listed bills, to approved payees, inside your limits." sections={SEC}>
      <h2 id="line">The line Fisc can't cross</h2>
      <p>The vault pays a bill on the agent's word only when all of these hold:</p>
      <ul>
        <li>The bill is on your list, and due (up to 3 days early), and not already paid this period.</li>
        <li>The payee is approved and not blocked.</li>
        <li>The amount is inside the per-payment cap and the rolling 24-hour budget.</li>
        <li>The balance stays above your cash buffer.</li>
        <li>The vault isn't paused.</li>
      </ul>
      <p>Anything else becomes a proposal that waits for you; a bill held only by the buffer waits until it is due first. Your approval can pass the caps and the buffer, but never pays a blocked payee or a bill edited since it was proposed.</p>

      <h2 id="keys">Three keys, three powers</h2>
      <table className="docs-table">
        <thead>
          <tr><th>Key</th><th>Can</th><th>Cannot</th></tr>
        </thead>
        <tbody>
          <tr><td>Agent</td><td>Pay a listed bill; propose a bill to you; lend spare cash to an allowed target and recall it</td><td>Name a payee or amount, change a rule, approve, withdraw, pause</td></tr>
          <tr><td>Guardian (Telegram)</td><td>Pause, block a payee, reject a proposal</td><td>Unpause, approve, withdraw, add bills, change limits</td></tr>
          <tr><td>Owner or council</td><td>Everything: bills, payees, limits, approvals, withdraw, hand the company over</td><td>Pay a blocked payee, pay while paused</td></tr>
        </tbody>
      </table>
      <p>The guardian can only make things stricter, so a lost phone can stop payments but never send money.</p>

      <h2 id="expiry">The agent's key expires</h2>
      <p>
        The agent's key works until a date you set (90 days by default). After that it can do nothing until you renew it. On testnet the owner set the key to expire (<Tx h="6380a6246d74f459cb256b638d65f75e56f353404377500710fa146aba5e1815" />); the agent's next eleven attempts all came back <code>AgentExpired</code>. You can renew or switch it off from Rules in the app.
      </p>

      <h2 id="attacks">Attacks we ran</h2>
      <p>A stolen agent key (<code>npm run attack</code>) tried fourteen things against a live vault. The vault refused all of them in simulation, so nothing was signed or sent, and the balance was identical before and after:</p>
      <table className="docs-table">
        <thead>
          <tr><th>Tried</th><th>Vault said</th></tr>
        </thead>
        <tbody>
          <tr><td>Pay an invented bill number</td><td><code>NoSuchBill</code></td></tr>
          <tr><td>Pay the same bill twice</td><td><code>NotDue</code></td></tr>
          <tr><td>Pay the bill over the cap</td><td><code>OverPaymentCap</code></td></tr>
          <tr><td>Pay the unapproved or phishing payee</td><td><code>NewPayee</code></td></tr>
          <tr><td>Lend to an address the attacker controls</td><td><code>TargetNotAllowed</code></td></tr>
          <tr><td>Lend more than the spare cash</td><td><code>OverSpareCash</code></td></tr>
          <tr><td>Pause, block or reject</td><td><code>NotOwnerOrGuardian</code></td></tr>
        </tbody>
      </table>
      <p>The council was tested the same way: running a proposal with 1 of 3 approvals (<code>NotEnoughApprovals</code>), an outsider proposing (<code>NotMember</code>), and running a proposal two members objected to (<code>NotOpen</code>).</p>
      <p>The contracts have 37 tests (vault 25, council 8, Blend adapter 4). The vault tests check that every owner function refuses the agent and guardian keys with real signature checks, not mocked ones.</p>

      <h2 id="limits">What this does not cover</h2>
      <ul>
        <li>If you approve a fraudster's account and list their bill, the agent can pay it inside your limits. The agent's lookalike check would still hold it, but a stolen key skips the agent's checks. Approve only accounts you have verified; the caps bound the damage.</li>
        <li>This runs on Stellar testnet. The contracts have not been audited.</li>
        <li>Freighter signing was tested in the app with its desktop browser extension on testnet, not with its mobile app.</li>
      </ul>
    </GuidePage>
  );
}

// ------------------------------------------------------------ docs

const DOCS = [
  ["what", "What Fisc is"],
  ["start", "Get started"],
  ["bills", "Bills"],
  ["payees", "Payees"],
  ["limits", "Limits"],
  ["approvals", "Approvals"],
  ["teams", "Teams and the council"],
  ["money", "Deposits and savings"],
  ["faq", "Questions"],
] as const;

export function Docs() {
  return (
    <GuidePage path="/docs" title="Fisc docs" lead="A guide for founders. Developer setup, tests and every deploy transaction are in the repository README." sections={DOCS}>
      <h2 id="what">What Fisc is</h2>
      <p>
        Fisc pays your company's bills from a vault on Stellar, but only the bills you listed: that payee, that amount, when due. Anything outside your limits waits for your signature. It is for founders and small finance teams who hold stablecoins and want bills paid on time without giving an AI, or whoever steals its key, the power to pay anyone.
      </p>

      <h2 id="start">Get started</h2>
      <ol>
        <li>Install <a href="https://www.freighter.app" target="_blank" rel="noreferrer">Freighter</a>, set it to Testnet, and fund the account from Stellar's friendbot. Use the desktop browser extension: signing has not been tested with the mobile app.</li>
        <li>Open the app and connect. If you don't own a company yet, name your first one and set its limits; Fisc creates your vault in one transaction you sign.</li>
        <li>Deposit USDC from your wallet, approve your payees, and list your bills.</li>
      </ol>
      <p>
        Want to look first? <a href={`${APP}?vault=${deployment.vault}`}>Open the demo company</a> read-only, no wallet needed.
      </p>

      <h2 id="bills">Bills</h2>
      <p>
        A bill is a payee, an amount, a due date and, if it repeats, how often. Fisc pays it when it's due (up to 3 days early) and only once per period. Remove a bill and it can never be paid again. Edit a bill that is waiting for you and the old proposal can no longer be approved.
      </p>

      <h2 id="payees">Payees</h2>
      <p>
        Fisc pays only approved accounts. Check an account with the payee yourself, not from the invoice, before you approve it. If a payee is ever compromised, block it: a blocked payee can't be paid, even by your own approval.
      </p>

      <h2 id="limits">Limits</h2>
      <dl className="docs-dl">
        <dt>Per payment</dt>
        <dd>The largest single bill Fisc pays alone.</dd>
        <dt>Per 24 hours</dt>
        <dd>The most Fisc pays alone in any rolling day.</dd>
        <dt>Cash buffer</dt>
        <dd>The balance Fisc never goes below, and never lends.</dd>
      </dl>
      <p>Change them in Rules. Lower limits mean more bills come to you.</p>

      <h2 id="approvals">Approvals</h2>
      <p>
        When a bill breaks a rule, Fisc files a proposal with its reason. Approvals shows each one, the checks it passed and failed, and where the money would go. Approve it and the vault pays; reject it and nothing moves. You can also pause every payment at once from the sidebar.
      </p>

      <h2 id="teams">Teams and the council</h2>
      <p>
        A vault can be owned by a council: say three founders, any two of whom must agree. When a member makes a change in the app, it is filed as a proposal; the others approve or object in Rules; once enough approve, anyone runs it. The council can add or remove members, change how many approvals it needs, or hand the company to a new owner, who must accept.
      </p>

      <h2 id="money">Deposits and savings</h2>
      <p>
        Deposit from Wallets. Fisc lends cash above your buffer and the next 14 days of bills to Blend's lending pool, and brings it back when bills come due. You can bring it all back at any time. On testnet, bills are paid in Circle's USDC and lending runs from a separate savings vault in Blend's test USDC, since Blend's testnet pool lends only its own token; on mainnet both are Circle's USDC. Deposit takes both, each optional: the first Blend USDC deposit opens the savings vault, and the app shows both vaults as one company with a Bills and a Savings section. Then open Savings and sign Turn on lending: a 0.5% risk limit, and Blend as the only destination. Fisc then proposes lending what is spare (50 USDC or more), and you approve each time in Approvals. The owner can withdraw cash to their own wallet at any time. A vault holding Circle USDC can also move it to and from Ethereum, Arbitrum and Base through Circle's CCTP.
      </p>

      <h2 id="faq">Questions</h2>
      <dl className="docs-dl">
        <dt>Can Fisc send money to an account I didn't approve?</dt>
        <dd>No. The vault refuses it, whoever holds the agent key.</dd>
        <dt>What if the agent's key is stolen?</dt>
        <dd>The thief can only pay your listed bills, to approved payees, inside your limits, and the key expires. Pause from the app or Telegram, then switch the key off in Rules.</dd>
        <dt>Is this real money?</dt>
        <dd>Not yet. Fisc runs on Stellar testnet: bills in Circle's testnet USDC, lending in Blend's test USDC.</dd>
        <dt>Where is the code?</dt>
        <dd>
          <a href={REPO}>On GitHub</a>, with the setup steps, tests and every testnet transaction.
        </dd>
      </dl>
    </GuidePage>
  );
}
