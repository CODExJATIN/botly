"use client";

import { useState } from "react";
import { Bot, RotateCcw, Sparkle } from "lucide-react";

const examples = [
  [
    "Shipping",
    "When will my order arrive?",
    "Standard delivery takes 3–5 business days. We’ll email a tracking link when your order ships.",
  ],
  [
    "Returns",
    "Can I return my order?",
    "Yes! You can return unused items within 30 days. Open your order email and select “Start a return”.",
  ],
  [
    "Gift cards",
    "Do you sell gift cards?",
    "Yes, digital gift cards start at $25. Choose a delivery date at checkout and we’ll email your gift.",
  ],
];

export default function Demo() {
  const [active, setActive] = useState(0);
  const [, question, answer] = examples[active];
  return (
    <div className="demo">
      <Sparkle className="star" size={60} strokeWidth={1.3} />
      <div className="chat">
        <div className="chatHead">
          <span>
            <Bot size={26} />
          </span>
          <div>
            Shop assistant<small>Sample conversation</small>
          </div>
          <button
            aria-label="Reset sample conversation"
            onClick={() => setActive(0)}
          >
            <RotateCcw size={17} />
          </button>
        </div>
        <div className="thread" aria-live="polite">
          <p>Hi there! How can I help?</p>
          <p>{question}</p>
          <p>{answer}</p>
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
    </div>
  );
}
