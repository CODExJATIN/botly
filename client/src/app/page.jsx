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
    "Start with FAQs, documents, or web pages your customers already rely on.",
  ],
  [
    MessagesSquare,
    "Test a conversation",
    "Ask real customer questions in the Playground and review the sources behind each answer.",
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
        <nav aria-label="Main navigation">
          <a href="#how">How it works</a>
          <Link href="/docs/getting-started">Docs</Link>
        </nav>
        <Link className="pill" href="/bots">
          Dashboard <ArrowUpRight size={17} aria-hidden="true" />
        </Link>
      </header>
      <main>
        <section className="hero">
          <div>
            <h1>
              Customer support <em>with sources.</em>
            </h1>
            <p className="intro">
              Turn your help docs into a support chatbot. Test its answers,
              check the sources, and add it to your website.
            </p>
            <div className="actions">
              <Link className="pill" href="/create-bot">
                Build your bot <ArrowRight size={19} aria-hidden="true" />
              </Link>
              <a href="#sample-chat">Try a sample <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
          </div>
          <Demo />
        </section>
        <section id="how">
          <h2>How it works</h2>
          <div className="steps">
            {steps.map(([Icon, title, description]) => (
              <article key={title}>
                <div>
                  <Icon size={22} aria-hidden="true" />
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
