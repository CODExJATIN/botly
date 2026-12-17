import Link from "next/link";
import {
  ArrowUpRight,
  ArrowRight,
  Bot,
  Files,
  MessagesSquare,
  CodeXml,
} from "lucide-react";
import Demo from "./Demo";
import "./home.css";

const steps = [
  [
    Files,
    "Add your knowledge",
    "Enter common questions and answers or import a CSV. Choose the topics your bot should cover.",
  ],
  [
    MessagesSquare,
    "Test a conversation",
    "Try customer questions in the playground and refine the answers before going live.",
  ],
  [
    CodeXml,
    "Connect your site",
    "Add the React widget to your website or use the API to build your own chat experience.",
  ],
];

export default function Home() {
  return (
    <div className="home">
      <header>
        <Link className="wordmark" href="/">
          <Bot size={32} />
          Botly
        </Link>
        <nav>
          <a href="#how">How it works</a>
          <Link href="/docs/getting-started">Docs</Link>
        </nav>
        <Link className="pill" href="/bots">
          Dashboard <ArrowUpRight size={17} />
        </Link>
      </header>
      <main>
        <section className="hero">
          <div>
            <p className="eyebrow">
              <i /> AI CUSTOMER SUPPORT
            </p>
            <h1>
              Your answers.
              <br />
              On <em>autopilot.</em>
            </h1>
            <p className="intro">
              Turn your FAQs into a chatbot that answers customer questions on
              your website, day or night.
            </p>
            <div className="actions">
              <Link className="pill" href="/create-bot">
                Build your bot <ArrowRight size={19} />
              </Link>
              <Link href="/docs/getting-started">
                Read the docs <ArrowUpRight size={17} />
              </Link>
            </div>
          </div>
          <Demo />
        </section>
        <section id="how">
          <h2>How it works</h2>
          <div className="steps">
            {steps.map(([Icon, title, description], i) => (
              <article key={title}>
                <div>
                  <Icon />0{i + 1}
                </div>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
