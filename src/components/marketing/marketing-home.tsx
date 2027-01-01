import type { ReactNode } from 'react'
import { Icon } from '../ui/icon'
import { PrizeIllustration } from './prize-illustration'

export interface MarketingHomeProps {
  styles: Record<string, string>
  appHref: string
  testnet: boolean
  year: number
  openNewTab?: boolean
  motion?: ReactNode
}

const prizes = (s: Record<string, string>) => [
  { label: 'First place', amount: '20', tone: s.yellow },
  { label: 'Second place', amount: '15', tone: s.pink },
  { label: 'Third place', amount: '10', tone: s.mint },
  { label: 'Participant 1', amount: '5', tone: s.slate },
  { label: 'Participant 2', amount: '5', tone: s.slate },
]
const PARTS = [
  { label: 'Part 1', status: 'Claimed' },
  { label: 'Part 2', status: 'Ready to claim' },
  { label: 'Part 3', status: 'Unlocks 15 Mar' },
  { label: 'Part 4', status: 'Unlocks 1 Apr' },
]
const STEPS = [
  {
    title: 'Set up your campaign',
    body: 'Choose your funding wallet, asset and expiry. Give every link the same amount, or set individual prizes.',
  },
  {
    title: 'Save your links. Approve the payment.',
    body: 'Kleym saves an Excel file of your links to your device and protects them with your passkey. Check the total, then approve the payment in your wallet.',
  },
  {
    title: 'Share each person’s link',
    body: 'Send recipients only their own link. They connect a supported wallet and claim. Follow confirmations from your campaign.',
  },
]
const QUESTIONS = [
  {
    title: 'Do I need recipients’ wallet addresses?',
    body: 'You can create and share open claim links without collecting addresses first. Each recipient connects their own supported wallet when claiming. Treat each link like a key: anyone who has it can claim under an open claim policy.',
  },
  {
    title: 'Can different people receive different amounts?',
    body: 'Yes. Set a default amount for the campaign, then assign custom amounts to individual links. For example, award 20, 15 and 10 USDC to prize winners, and 5 USDC to each remaining participant. Review the total before funding.',
  },
  {
    title: 'Can I pay one prize in parts?',
    body: 'Yes. Split a prize into two to four parts and choose when each one unlocks. The recipient uses the same link each time. A part cannot be claimed before its unlock time, and after the campaign ends you can take back only the parts nobody claimed.',
  },
  {
    title: 'Can someone claim without connecting a wallet?',
    body: 'Yes, on an open or claim-code link. The recipient types the Stellar address of an account that already accepts the prize’s asset, checks it, and claims. Kleym refuses an address that cannot receive the prize before anything is sent.',
  },
  {
    title: 'Can I use Kleym on my phone?',
    body: 'Yes. You can create campaigns and open claim links in Android Chrome with Varial Wallet Mobile. On desktop, use the Varial Wallet extension. Return to the original browser tab after wallet approval to follow the result. Lantern integration is being prepared and will be available after its wallet release is verified.',
  },
  {
    title: 'What happens when a link expires?',
    body: 'An expired link can no longer be claimed by its recipient. You can then take back what nobody claimed, including single parts of a split prize: open the campaign, choose Get it back and approve it in your wallet. It does not come back by itself.',
  },
  {
    title: 'What should I save before sharing?',
    body: 'Keep your links file private: anyone who has a link can use it. Lost the file? Your passkey, or the 12 backup words you can use instead, makes the same links again. The links are made in your browser and never sent to Kleym, so Kleym cannot recover them for you. Give each person only their own link.',
  },
]

export function MarketingHome({
  styles: s,
  appHref,
  testnet,
  year,
  openNewTab = false,
  motion,
}: MarketingHomeProps) {
  return (
    <div className={s.home} id="top" data-home-motion-root>
      {motion}
      <a href="#main-content" className={s.skip}>
        Skip to content
      </a>
      <header className={s.header}>
        <div className={`${s.wrap} ${s.headerInner}`}>
          <a href="#top" className={s.brand} aria-label="Kleym home">
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
            <img src="/brand/kleym-k.png" alt="" width={32} height={32} />
            <span>Kleym</span>
          </a>
          <nav className={s.nav} aria-label="Homepage">
            <a href="#how-it-works">How it works</a>
            <a href="#campaigns">Campaigns</a>
            <a href="#questions">Questions</a>
          </nav>
          <a
            data-home-app-link href={appHref}
            target={openNewTab ? '_blank' : undefined}
            rel={openNewTab ? 'noopener noreferrer' : undefined}
            className={s.signIn}
          >
            Open App <Icon name="arrow_forward" size={16} />
          </a>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <div className={s.heroBand}>
          <section
            className={`${s.wrap} ${s.hero}`}
            aria-labelledby="hero-title"
          >
            <div className={s.heroCopy}>
              <h1 id="hero-title">
                A prize for everyone.
                <br />A link for each.
              </h1>
              <p className={s.lead}>
                Send USDC or XLM to your winners, contributors and community.
                Set the amounts, fund a campaign, and share a personal claim
                link with each recipient.
              </p>
              <div className={s.heroActions}>
                <a
                  data-home-app-link href={appHref}
                  target={openNewTab ? '_blank' : undefined}
                  rel={openNewTab ? 'noopener noreferrer' : undefined}
                  className={s.primary}
                >
                  Create a campaign <Icon name="arrow_forward" size={18} />
                </a>
                <a href="#how-it-works" className={s.textLink}>
                  See how it works <Icon name="expand_more" size={18} />
                </a>
              </div>
              <p className={s.heroNote}>
                <Icon name="check_circle" size={16} />
                No recipient addresses to collect before sharing.
              </p>
              <ul className={s.occasions} aria-label="Ways to use Kleym">
                <li>
                  <span className={s.yellow}>
                    <Icon name="redeem" size={24} />
                  </span>
                  <div>
                    <strong>Prize winners</strong>
                    <p>Make every place count.</p>
                  </div>
                </li>
                <li>
                  <span className={s.pink}>
                    <Icon name="verified_user" size={24} />
                  </span>
                  <div>
                    <strong>Contributors</strong>
                    <p>Reward their contribution.</p>
                  </div>
                </li>
                <li>
                  <span className={s.mint}>
                    <Icon name="campaign" size={24} />
                  </span>
                  <div>
                    <strong>Your community</strong>
                    <p>Share something back.</p>
                  </div>
                </li>
              </ul>
            </div>
            <figure
              className={s.preview}
              aria-label="Illustrative campaign with five custom prize amounts"
            >
              <div className={s.illustration}>
                <PrizeIllustration />
              </div>
              <div className={s.campaignPreview}>
                <div className={s.previewTop}>
                  <span className={s.previewMark}>
                    <Icon name="campaign" size={20} />
                  </span>
                  <span>Community prize campaign</span>
                  <span className={s.example}>Example</span>
                </div>
                <div className={s.previewHeading}>
                  <div>
                    <p>Total to distribute</p>
                    <p className={s.total}>
                      55 <span>USDC</span>
                    </p>
                  </div>
                  <span className={s.linkCount}>
                    <Icon name="link" size={16} />5 individual links
                  </span>
                </div>
                <table className={s.prizes}>
                  <caption className={s.visuallyHidden}>
                    Example prize allocations
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Recipient label</th>
                      <th scope="col">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prizes(s).map((prize, index) => (
                      <tr key={prize.label}>
                        <th scope="row">
                          <span className={`${s.prizeNumber} ${prize.tone}`}>
                            {index + 1}
                          </span>
                          {prize.label}
                        </th>
                        <td>
                          {prize.amount}
                          <span> USDC</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className={s.previewBottom}>
                  <Icon name="download" size={18} />
                  <span>One private export. A link for every recipient.</span>
                </div>
              </div>
              <div className={s.claimPreview}>
                <span className={s.claimIcon}>
                  <Icon name="redeem" size={24} />
                </span>
                <div>
                  <p>Your first-place prize</p>
                  <p className={s.claimAmount}>
                    20 <span>USDC</span>
                  </p>
                  <p className={s.claimCaption}>From a link to your wallet</p>
                </div>
                <Icon name="arrow_forward" size={20} />
              </div>
              <figcaption>
                Illustrative example. No funds are transferred here.
              </figcaption>
            </figure>
          </section>
        </div>
        <div className={s.factStrip}>
          <div className={s.wrap}>
            <span>
              <Icon name="toll" size={20} />
              Built on Stellar
            </span>
            <span>
              <Icon name="link" size={20} />
              Individual claim links
            </span>
            <span>
              <Icon name="account_balance_wallet" size={20} />
              Wallet-approved funding
            </span>
          </div>
        </div>
        <section
          id="campaigns"
          data-home-reveal
          className={`${s.wrap} ${s.campaigns} ${s.section}`}
          aria-labelledby="campaigns-title"
        >
          <div className={s.sectionIntro}>
            <p className={s.sectionLabel}>For campaign creators</p>
            <h2 id="campaigns-title">
              Your distribution.
              <br />
              Your way.
            </h2>
            <p>
              One campaign for the whole group, with the flexibility to make
              every prize different.
            </p>
            <a
              data-home-app-link href={appHref}
              target={openNewTab ? '_blank' : undefined}
              rel={openNewTab ? 'noopener noreferrer' : undefined}
              className={s.textLink}
            >
              Sign in to create a campaign{' '}
              <Icon name="arrow_forward" size={18} />
            </a>
          </div>
          <div className={s.features}>
            <article>
              <span>
                <Icon name="redeem" size={24} />
              </span>
              <h3>Amounts that fit the occasion</h3>
              <p>
                Use a fixed amount for everyone or customise individual links
                for winners and participants.
              </p>
            </article>
            <article>
              <span>
                <Icon name="history" size={24} />
              </span>
              <h3>A clear expiry</h3>
              <p>
                Choose when claiming ends. After that, take back what nobody
                claimed with your wallet’s approval.
              </p>
            </article>
            <article>
              <span>
                <Icon name="download" size={24} />
              </span>
              <h3>Links you keep privately</h3>
              <p>
                Your links are made in your browser and saved to your device
                before you pay. You choose who gets each one.
              </p>
            </article>
            <article>
              <span>
                <Icon name="check_circle" size={24} />
              </span>
              <h3>Confirmation you can follow</h3>
              <p>
                See funding and claim status in your campaign, with public
                transaction receipts for ledger confirmation.
              </p>
            </article>
            <article>
              <span>
                <Icon name="toll" size={24} />
              </span>
              <h3>Costs before you pay</h3>
              <p>
                Check the total and any network costs before your wallet asks
                you to approve.
              </p>
            </article>
            <article>
              <span>
                <Icon name="verified_user" size={24} />
              </span>
              <h3>Checks before money moves</h3>
              <p>
                Kleym follows account changes in your wallet and stops when it
                is on the wrong network.
              </p>
            </article>
          </div>
        </section>
        <section
          id="split-prizes"
          data-home-reveal
          className={`${s.wrap} ${s.campaigns} ${s.split} ${s.section}`}
          aria-labelledby="split-title"
        >
          <figure className={s.preview} aria-label="Illustrative prize paid in four parts">
            <div className={s.campaignPreview}>
              <div className={s.previewTop}>
                <span className={s.previewMark}>
                  <Icon name="redeem" size={20} />
                </span>
                <span>One prize, one link</span>
                <span className={s.example}>Example</span>
              </div>
              <div className={s.previewHeading}>
                <div>
                  <p>Paid in 4 parts</p>
                  <p className={s.total}>
                    400 <span>USDC</span>
                  </p>
                </div>
              </div>
              <table className={s.prizes}>
                <caption className={s.visuallyHidden}>Example unlock schedule</caption>
                <thead>
                  <tr>
                    <th scope="col">100 USDC each</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {PARTS.map((part, index) => (
                    <tr key={part.label}>
                      <th scope="row">
                        <span className={`${s.prizeNumber} ${index < 2 ? s.mint : s.slate}`}>{index + 1}</span>
                        {part.label}
                      </th>
                      <td>{part.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <figcaption>Illustrative example. No funds are transferred here.</figcaption>
          </figure>
          <div className={s.sectionIntro}>
            <p className={s.sectionLabel}>New: split prizes</p>
            <h2 id="split-title">
              One prize.
              <br />
              Paid in parts.
            </h2>
            <p>
              Split a prize into up to four parts and choose when each one
              unlocks. The recipient comes back to the same link for every part.
            </p>
            <p>
              If a part is never claimed, you can take back just that part after
              the campaign ends.
            </p>
          </div>
        </section>
        <section
          id="how-it-works"
          className={s.how}
          aria-labelledby="how-title"
        >
          <div className={`${s.wrap} ${s.section}`} data-home-reveal>
            <div className={s.howHeading}>
              <div>
                <p className={s.sectionLabel}>How it works</p>
                <h2 id="how-title">From campaign to wallet.</h2>
              </div>
              <p>
                Check the amounts, save your links, and let each person claim
                their own prize.
              </p>
            </div>
            <ol className={s.steps}>
              {STEPS.map((step, index) => (
                <li key={step.title}>
                  <span className={s.stepNumber}>{index + 1}</span>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section className={s.recipient} aria-labelledby="recipient-title">
          <div className={`${s.wrap} ${s.recipientInner}`} data-home-reveal>
            <div>
              <p className={s.sectionLabel}>For recipients</p>
              <h2 id="recipient-title">
                Got a link?
                <br />
                Your prize starts there.
              </h2>
              <p>
                Open your personal claim link on desktop or Android. Check the
                asset and amount, connect your wallet, then choose Claim.
              </p>
              <p className={s.recipientNote}>
                Use Varial Wallet’s desktop extension or mobile app. Eligible
                sponsored claims cover network fees and required wallet setup
                without an XLM top-up.
              </p>
            </div>
            <ol className={s.recipientSteps}>
              <li>
                <span>
                  <Icon name="link" size={24} />
                </span>
                <div>
                  <h3>Open your link</h3>
                  <p>Use the complete URL shared by the creator.</p>
                </div>
              </li>
              <li>
                <span>
                  <Icon name="account_balance_wallet" size={24} />
                </span>
                <div>
                  <h3>Connect your wallet, or type your address</h3>
                  <p>
                    Check the receiving address and network. Open and claim-code
                    links also accept a typed Stellar address.
                  </p>
                </div>
              </li>
              <li>
                <span>
                  <Icon name="check_circle" size={24} />
                </span>
                <div>
                  <h3>Claim and check the receipt</h3>
                  <p>
                    Follow any wallet approval, then return to the claim page
                    for confirmation.
                  </p>
                </div>
              </li>
            </ol>
          </div>
        </section>
        <section
          id="questions"
          className={`${s.wrap} ${s.section} ${s.faq}`}
          aria-labelledby="questions-title"
        >
          <div>
            <p className={s.sectionLabel}>Before you begin</p>
            <h2 id="questions-title">A few useful answers.</h2>
            <p>
              Know what to save, which wallet to use, and what happens to unused
              links.
            </p>
          </div>
          <div className={s.questions}>
            {QUESTIONS.map((question) => (
              <details key={question.title}>
                <summary>
                  {question.title}
                  <Icon name="add" size={20} />
                </summary>
                <p>{question.body}</p>
              </details>
            ))}
          </div>
        </section>
        <section
          className={`${s.wrap} ${s.finalSection}`}
          aria-labelledby="start-title"
        >
          <div className={s.finalCta} data-home-reveal>
            <div>
              <h2 id="start-title">Make your next prize a link.</h2>
              <p>
                {testnet
                  ? 'Start with a Testnet campaign and try the complete flow.'
                  : 'Review your campaign and approve funding from your wallet.'}
              </p>
            </div>
            <a
              data-home-app-link href={appHref}
              target={openNewTab ? '_blank' : undefined}
              rel={openNewTab ? 'noopener noreferrer' : undefined}
              className={s.primary}
            >
              Open Kleym <Icon name="arrow_forward" size={18} />
            </a>
          </div>
        </section>
      </main>
      <footer className={s.footer}>
        <div className={`${s.wrap} ${s.footerTop}`}>
          <div>
            <a href="#top" className={s.brand}>
              {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
              <img src="/brand/kleym-k.png" alt="" width={24} height={24} />
              <span>Kleym</span>
            </a>
            <p>Stellar assets. Personal claim links.</p>
            <p>A product by Artisam Labs.</p>
          </div>
          <nav aria-label="Footer">
            <a href="#how-it-works">How it works</a>
            <a href="#questions">Questions</a>
            <a
              data-home-app-link href={appHref}
              target={openNewTab ? '_blank' : undefined}
              rel={openNewTab ? 'noopener noreferrer' : undefined}
            >
              Open App
            </a>
          </nav>
        </div>
        <div className={`${s.wrap} ${s.footerBottom}`}>
          <span>© {year} Kleym</span>
          <span>
            {testnet
              ? 'Stellar Testnet · Test assets have no monetary value'
              : 'Built on Stellar'}
          </span>
        </div>
      </footer>
    </div>
  )
}

