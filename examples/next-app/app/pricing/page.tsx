import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Acme Notes is free for teams of up to three. Team and Business plans add unlimited members, history and SSO.",
  alternates: { canonical: "/pricing" },
};

const plans = [
  {
    name: "Free",
    price: "$0",
    period: "forever",
    blurb: "For individuals and small teams getting started.",
    features: ["Up to 3 members", "Unlimited notes", "30 days of version history", "Community support"],
    cta: "Get started",
  },
  {
    name: "Team",
    price: "$8",
    period: "per member / month",
    blurb: "For growing teams that share knowledge every day.",
    features: ["Unlimited members", "1 year of version history", "Shared templates", "Email support"],
    cta: "Start free trial",
    featured: true,
  },
  {
    name: "Business",
    price: "$16",
    period: "per member / month",
    blurb: "For organisations with security and compliance needs.",
    features: ["Everything in Team", "SAML SSO and SCIM", "End-to-end encryption", "Audit log export"],
    cta: "Contact sales",
  },
];

const comparison: [string, string, string, string][] = [
  ["Members", "3", "Unlimited", "Unlimited"],
  ["Notes", "Unlimited", "Unlimited", "Unlimited"],
  ["Version history", "30 days", "1 year", "Unlimited"],
  ["Offline sync", "Yes", "Yes", "Yes"],
  ["API access", "Yes", "Yes", "Yes"],
  ["SAML SSO", "No", "No", "Yes"],
  ["End-to-end encryption", "No", "No", "Yes"],
  ["Support", "Community", "Email", "Priority, 4h response"],
];

export default function PricingPage() {
  return (
    <div className="container page">
      <header className="page-header page-header--center">
        <p className="eyebrow">Pricing</p>
        <h1>Simple pricing for teams of every size</h1>
        <p className="lead">Start free. Upgrade when your team grows. Prices in USD, billed annually.</p>
      </header>

      <div className="pricing-grid">
        {plans.map((plan) => (
          <section key={plan.name} className={plan.featured ? "card plan plan--featured" : "card plan"}>
            <h2>{plan.name}</h2>
            <p className="plan__price">
              {plan.price} <span className="muted">{plan.period}</span>
            </p>
            <p>{plan.blurb}</p>
            <ul>
              {plan.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
            <Link href="/docs/getting-started" className={plan.featured ? "button" : "button button--ghost"}>
              {plan.cta}
            </Link>
          </section>
        ))}
      </div>

      <section className="section">
        <h2>Compare plans</h2>
        <div className="table-wrap">
          <table className="compare-table">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Free</th>
                <th>Team</th>
                <th>Business</th>
              </tr>
            </thead>
            <tbody>
              {comparison.map(([feature, ...values]) => (
                <tr key={feature}>
                  <td>{feature}</td>
                  {values.map((value, i) => (
                    <td key={i}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <h2>Questions</h2>
        <dl className="faq">
          <dt>Is there a free trial of the paid plans?</dt>
          <dd>Yes. Team and Business include a 14-day trial. No card required.</dd>
          <dt>Do you offer discounts for non-profits and schools?</dt>
          <dd>Non-profits and accredited schools get the Team plan at 50% off.</dd>
          <dt>What happens to my notes if I cancel?</dt>
          <dd>Your workspace becomes read-only on the Free plan. You can export everything as markdown at any time.</dd>
        </dl>
      </section>
    </div>
  );
}
