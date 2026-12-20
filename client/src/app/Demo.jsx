"use client";

import { useState } from "react";
import { Bot, FileText, RotateCcw } from "lucide-react";

const examples = [
  [
    "Shipping",
    "When will my order arrive?",
    "Standard delivery takes 3–5 business days. We’ll email a tracking link when your order ships.",
    "Shipping policy",
  ],
  [
    "Returns",
    "Can I return my order?",
    "Yes! You can return unused items within 30 days. Open your order email and select “Start a return”.",
    "Returns policy",
  ],
  [
    "Gift cards",
    "Do you sell gift cards?",
    "Yes, digital gift cards start at $25. Choose a delivery date at checkout and we’ll email your gift.",
    "Gift card FAQ",
  ],
];

export default function Demo() {
  const [active, setActive] = useState(0);
  const [, question, answer, source] = examples[active];
  return (
    <section className="demo" id="sample-chat" aria-label="Sample support chat">
      <div className="chat">
        <div className="chatHead">
          <span className="chatIcon">
            <Bot size={24} aria-hidden="true" />
          </span>
          <div>
            Shop assistant<small>Interactive sample</small>
          </div>
          <button
            aria-label="Reset sample conversation"
            onClick={() => setActive(0)}
          >
            <RotateCcw size={17} aria-hidden="true" />
          </button>
        </div>
        <div className="thread" aria-live="polite">
          <p className="sampleQuestion">{question}</p>
          <div className="sampleAnswer">
            <p>{answer}</p>
            <span className="sampleSource">
              <FileText size={13} aria-hidden="true" /> {source}
            </span>
          </div>
        </div>
        <div className="topics">
          {examples.map(([name], i) => (
            <button
              key={name}
              aria-pressed={i === active}
              onClick={() => setActive(i)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
