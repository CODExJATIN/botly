import { sendChat } from "../../client/src/lib/chat-delivery.mjs";
import GroundedReply from "./GroundedReply.jsx";
import React, { useState, useEffect, useRef } from "react";
import { FiSend, FiMessageCircle, FiX, FiZap, FiRotateCcw } from "react-icons/fi";
import { BsRobot } from "react-icons/bs";
import axios from "axios";
import "./botly.css";

export default function BotlyBot(props) {
  return <BotlySession key={props.apikey} {...props} />;
}

function BotlySession({
  apikey,
  primaryColor = "#1d4ed8",
  secondaryColor = "#f8fafc",
  title = "Botly Assistant",
  initialMessage = "Welcome! How can I help you today?",
  botAvatar = null,
}) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([
    { sender: "bot", text: initialMessage },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [progress, setProgress] = useState("");
  const [preview, setPreview] = useState("");
  const chatRef = useRef(null);
  const conversation = useRef({});
  useEffect(() => () => {
    conversation.current.controller?.abort();
    conversation.current = {};
  }, []);
  const endpoint = `${import.meta.env.VITE_API_URL}/bot-api`;

  const reset = async () => {
    const active = conversation.current;
    if (loading || active.resetting) return;
    active.resetting = true;
    try {
      if (active.token) {
        await axios.post(endpoint + "/conversation/reset", {}, {
          headers: { apikey, "X-Conversation-Token": active.token },
        });
      }
    } catch (error) {
      if (error.response?.data?.code !== "CONVERSATION_RESTART") {
        active.resetting = false;
        setMessages((prev) => [...prev, { sender: "bot", text: "Couldn’t reset the conversation. Try again." }]);
        return;
      }
    }
    conversation.current = {};
    setMessages([{ sender: "bot", text: initialMessage }]);
  };

  const handleSend = async () => {
    const active = conversation.current;
    if (!input.trim() || loading || active.controller || active.resetting) return;
    const userMessage = { sender: "user", text: input };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    const controller = new AbortController();
    active.controller = controller;
    const idempotency = active.token && (active.retry?.message === userMessage.text
      ? active.retry.key : globalThis.crypto?.randomUUID?.());
    setLoading(true);

    try {
      const response = await sendChat({
        endpoint, apikey, token: active.token, message: userMessage.text, idempotency,
        signal: controller.signal,
        updates: {
          accepted: () => {
            active.retry = idempotency ? { message: userMessage.text, key: idempotency } : undefined;
            if (conversation.current === active) setStreaming(true);
          },
          progress: (text) => { if (conversation.current === active) setProgress(text); },
          delta: (text) => { if (conversation.current === active) setPreview(text); },
        },
      });
      if (conversation.current !== active) return;
      active.token = response.token;
      active.retry = undefined;
      setMessages((prev) => [
        ...prev,
        {
          meta: response.meta,
          sender: "bot",
          text: response.reply || "Sorry, I didn’t understand that.",
        },
      ]);
    } catch (error) {
      if (conversation.current !== active) return;
      if (active.token && error.code === "CONVERSATION_RESTART") {
        conversation.current = {};
        setMessages([{ sender: "bot", text: "A new conversation has started. Send your message again." }]);
        setInput(userMessage.text);
        setLoading(false);
        setStreaming(false);
        setProgress("");
        setPreview("");
        return;
      }
      if (active.retry || controller.signal.aborted) setInput(userMessage.text);
      setMessages((prev) => [
        ...prev,
        { sender: "bot", text: controller.signal.aborted ? "Response stopped." : "Couldn’t complete the response. Try again." },
      ]);
    } finally {
      if (conversation.current === active) {
        active.controller = undefined;
        setLoading(false);
        setStreaming(false);
        setProgress("");
        setPreview("");
      }
    }
  };

  useEffect(() => {
    chatRef.current?.scrollTo({
      top: chatRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, loading, preview]);

  return (
    <>
      {/* Chat Window Wrapper (Always Rendered, Animated) */}
      <div
        className={`fixed bottom-5 right-5 md:right-6 z-50 transition-all duration-500 ease-in-out transform ${
          open
            ? "opacity-100 scale-100 translate-y-0 pointer-events-auto"
            : "opacity-0 scale-90 translate-y-4 pointer-events-none"
        }`}
      >
        <div className="w-[90vw] sm:w-[360px] h-[520px] bg-white shadow-2xl rounded-xl border border-gray-200 flex flex-col overflow-hidden font-sans">
          {/* Header */}
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ backgroundColor: primaryColor }}
          >
            <div className="flex items-center gap-2 text-white">
              {botAvatar ? (
                <img
                  src={botAvatar}
                  alt="Bot Avatar"
                  className="w-5 h-5 rounded-full object-cover"
                />
              ) : (
                <BsRobot size={20} />
              )}
              <h2 className="text-lg font-medium">{title}</h2>
            </div>
            <div className="flex items-center gap-3 text-white">
              <button onClick={reset} aria-label="Reset conversation" disabled={loading}>
                <FiRotateCcw size={18} />
              </button>
              <button
              onClick={() => setOpen(false)}
              aria-label="Close chat"
              className="text-white hover:scale-110 transition"
            >
              <FiX size={20} />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div
            ref={chatRef}
            className="flex-1 px-4 py-3 overflow-y-auto space-y-4 scrollbar-thin scrollbar-thumb-gray-300"
            style={{ backgroundColor: secondaryColor }}
          >
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.sender === "user" ? "justify-end" : "justify-start"}`}
              >
                {msg.sender === "user" ? (
                  <div
                    className="px-4 py-2 rounded-xl text-sm max-w-[80%] shadow-sm text-white"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {msg.text}
                  </div>
                ) : (
                  <div className="px-4 py-2 rounded-xl text-sm max-w-[80%] shadow-sm bg-gray-100 text-gray-800 border">
                    <GroundedReply text={msg.text} meta={msg.meta} />
                  </div>
                )}
              </div>
            ))}
            {loading && (
              <div className="flex justify-start">
                <div className="px-4 py-2 rounded-xl text-sm bg-gray-100 text-gray-800 border shadow-sm flex items-center gap-2">
                  <FiZap className="animate-spin" size={14} />
                  <span role="status" className="whitespace-pre-line">{preview || progress || "Bot is typing…"}</span>
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="border-t bg-white">
            <div className="flex items-center gap-2 px-3 py-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSend()}
                placeholder="Type your message..."
                className="flex-1 px-4 py-2 rounded-full border text-sm outline-none focus:ring-2"
                style={{ "--primary-color": primaryColor }}
              />
              {streaming ? (
                <button onClick={() => conversation.current.controller?.abort()} className="rounded-full px-3 py-2 bg-gray-100 text-sm text-gray-800">Stop</button>
              ) : (
              <button
                onClick={handleSend}
                aria-label="Send message"
                className="p-2 text-white rounded-full shadow-md hover:scale-105 transition"
                style={{ backgroundColor: primaryColor }}
              >
                <FiSend size={18} />
              </button>
              )}
            </div>
            <div className="text-center text-xs text-gray-400 pb-2">
              Powered by{" "}
              <span className="font-semibold text-gray-500">Botly</span>
            </div>
          </div>
        </div>
      </div>

      {/* Floating Button */}
      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label="Open chat"
          className="fixed bottom-5 right-5 md:right-6 w-14 h-14 rounded-full shadow-xl flex items-center justify-center text-white text-2xl hover:scale-110 transition z-50"
          style={{ backgroundColor: primaryColor }}
        >
          <FiMessageCircle size={24} />
        </button>
      )}
    </>
  );
}
