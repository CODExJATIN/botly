// @vitest-environment jsdom
import { test, vi, expect } from "vitest";
import { createElement } from "react";
import { render, fireEvent } from "@testing-library/react";
import Widget from "botly-bots/dist/botly-bot.es.js";

// jsdom omits scrollTo and React may run the widget effect during later cleanup.
HTMLElement.prototype.scrollTo = vi.fn();

test("published widget sends the public contract and displays the reply", async () => {
  const captured = {};
  class Transport {
    onloadend = null;
    open(method, url) {
      captured.method = method;
      captured.path = new URL(url).pathname;
    }
    setRequestHeader(name, value) {
      captured[name.toLowerCase()] = value;
    }
    getAllResponseHeaders() {
      return "Content-Type: application/json";
    }
    send(data) {
      captured.body = JSON.parse(data);
      this.status = 201;
      this.responseText = JSON.stringify({
        statusCode: 201,
        success: true,
        message: "bot response",
        data: "widget reply",
      });
      this.onloadend();
    }
  }
  vi.stubGlobal("XMLHttpRequest", Transport);
  const view = render(createElement(Widget, { apikey: "example" }));
  try {
    const field = view.getByPlaceholderText("Type your message...");
    fireEvent.change(field, { target: { value: "hello" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await view.findByText("widget reply");
    expect(captured).toMatchObject({
      path: "/bot-api/botResponse",
      method: "POST",
      apikey: "example",
      body: { userMessage: "hello" },
    });
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});
