import { sendChat } from "../../lib/chat-delivery.mjs";
import axios from "axios";
import ChatHeader from "./ChatHeader";
import MessageList from "./MessageList";
import MessageInput from "./MessageInput";
import QuickPrompts from "./QuickPrompts";
import { useEffect, useState, useRef } from "react";

const ChatSection = ({
  selectedBot,
  messages,
  setMessages,
  inputMessage,
  setInputMessage,
  isTyping,
  setIsTyping,
}) => {
  const conversation = useRef({});
  const [progress, setProgress] = useState("");
  const [preview, setPreview] = useState("");
  const [streaming, setStreaming] = useState(false);
  useEffect(() => () => {
    conversation.current.controller?.abort();
    conversation.current = {};
  }, [selectedBot.apikey]);
  const quickPrompts = [
    "Tell me about your capabilities",
    "How can you help me?",
    "What's your expertise?",
    "Show me an example",
  ];

  const [faqs, setFaqs] = useState(quickPrompts);
  useEffect(() => {
    const fetchFAQs = async () => {
      try {
        const response = await axios.post(
          `/frontend-api/getMFAQs`,
          {},
          {
            headers: {
              apikey: selectedBot.apikey,
            },
          },
        );

        // Extracting just the 'representative' strings into an array
        const faqStrings = response.data.data.map(
          (item) => item.representative,
        );

        setFaqs(faqStrings);
      } catch (error) {
        console.log(error);
      }
    };

    fetchFAQs();
  }, [selectedBot]);

  const initialMessage = (content) => ({
    id: crypto.randomUUID(),
    role: "assistant",
    content,
    timestamp: new Date(),
  });

  const clearChat = async () => {
    const active = conversation.current;
    if (active.resetting) return;
    active.resetting = true;
    active.controller?.abort();
    try {
      if (active.token) {
        await axios.post("/bot-api/conversation/reset", {}, {
          headers: { apikey: selectedBot.apikey, "X-Conversation-Token": active.token },
        });
      }
    } catch (error) {
      if (conversation.current !== active) return;
      if (error.response?.data?.code !== "CONVERSATION_RESTART") {
        active.resetting = false;
        setMessages((prev) => [...prev, initialMessage("Couldn’t reset the conversation. Try again.")]);
        return;
      }
    }
    if (conversation.current !== active) return;
    conversation.current = {};
    setIsTyping(false);
    setStreaming(false);
    setProgress("");
    setPreview("");
    setMessages([initialMessage(`Hello! I'm ${selectedBot.botname}. How can I assist you today?`)]);
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    const active = conversation.current;
    if (!inputMessage.trim() || isTyping || active.controller || active.resetting) return;

    const userMessage = {
      id: Date.now().toString(),
      role: "user",
      content: inputMessage,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInputMessage("");
    const controller = new AbortController();
    active.controller = controller;
    const idempotency = active.token && (active.retry?.message === userMessage.content
      ? active.retry.key : crypto.randomUUID());
    setIsTyping(true);

    try {
      const response = await sendChat({
        endpoint: "/bot-api",
        apikey: selectedBot.apikey,
        message: userMessage.content,
        token: active.token,
        idempotency,
        signal: controller.signal,
        stream: Boolean(selectedBot.deliveryStream),
        updates: {
          accepted: () => {
            active.retry = idempotency ? { message: userMessage.content, key: idempotency } : undefined;
            if (conversation.current === active) setStreaming(true);
          },
          progress: (text) => { if (conversation.current === active) setProgress(text); },
          delta: (text) => { if (conversation.current === active) setPreview(text); },
        },
      });
      if (conversation.current !== active || active.resetting) return;
      active.retry = undefined;
      active.token = response.token;

      const botMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        meta: response.meta,
        content: response.reply || "Sorry, I didn’t understand that.",
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, botMessage]);
    } catch (error) {
      if (conversation.current !== active || active.resetting) return;
      if (active.token && error.code === "CONVERSATION_RESTART") {
        conversation.current = {};
        setMessages([initialMessage("A new conversation has started. Send your message again.")]);
        setInputMessage(userMessage.content);
        setIsTyping(false);
        setStreaming(false);
        setProgress("");
        setPreview("");
        return;
      }
      if (active.retry || controller.signal.aborted) setInputMessage(userMessage.content);
      const errorMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: controller.signal.aborted ? "Response stopped." : "Couldn’t complete the response. Try again.",
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      if (conversation.current === active) {
        active.controller = undefined;
        setIsTyping(false);
        setStreaming(false);
        setProgress("");
        setPreview("");
      }
    }
  };

  return (
    <div className="flex flex-col bg-gray-900/50 border border-gray-700/50 rounded-xl overflow-hidden lg:col-span-2 min-h-[calc(100vh-180px)]">
      <ChatHeader bot={selectedBot} clearChat={clearChat} />

      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Scrollable message list only */}
        <div className="flex-1 overflow-y-auto px-4 py-2">
          <MessageList messages={messages} isTyping={isTyping} progress={progress} preview={preview} />
        </div>

        {/* Quick prompts directly above input field */}
        {messages.length === 1 && (
          <div className="px-4 py-2 border-t border-gray-700 bg-gray-800/50">
            <QuickPrompts prompts={faqs} setInputMessage={setInputMessage} />
          </div>
        )}

        {/* Input field */}
        <div className="p-3 border-t border-gray-700 bg-gray-900">
          <MessageInput
            inputMessage={inputMessage}
            setInputMessage={setInputMessage}
            isTyping={isTyping}
            handleSendMessage={handleSendMessage}
            onStop={streaming ? () => conversation.current.controller?.abort() : undefined}
          />
        </div>
      </div>
    </div>
  );
};

export default ChatSection;
