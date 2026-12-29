
require("dotenv").config();

const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-helium";

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    provider: "Google Gemini",
    model: MODEL
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Missing GEMINI_API_KEY in your .env file."
      });
    }

    const messages = req.body.messages;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Please send a message."
      });
    }

    // Keep only valid chat messages and limit history size.
    const history = messages
      .filter(m =>
        m &&
        ["user", "assistant", "model"].includes(m.role) &&
        typeof m.content === "string"
      )
      .slice(-20);

    if (!history.length) {
      return res.status(400).json({
        error: "No valid messages were provided."
      });
    }

    // Convert the conversation into a clear prompt.
    const conversation = history.map(m => {
      const role = m.role === "user" ? "User" : "Assistant";
      return `${role}: ${m.content}`;
    }).join("\n\n");

    const prompt = `
You are Nova AI, a helpful, friendly AI assistant.
Give clear, accurate, age-appropriate answers.
If you are unsure about something, say so.

Continue this conversation:

${conversation}

Assistant:
`;

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": API_KEY,
          "Api-Revision": "2026-05-20"
        },
        body: JSON.stringify({
          model: MODEL,
          input: prompt
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API error:", data);

      return res.status(response.status).json({
        error:
          data.error?.message ||
          data.message ||
          "Gemini API request failed."
      });
    }

    const reply =
      data.output_text ||
      data.steps
        ?.filter(step => step.type === "model_output")
        .flatMap(step => step.content || [])
        .filter(item => item.type === "text")
        .map(item => item.text)
        .join("\n") ||
      "";

    if (!reply) {
      return res.status(502).json({
        error: "Gemini returned an empty response."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("Nova AI server error:", error);

    res.status(500).json({
      error: error.message || "Could not connect to Gemini."
    });
  }
});

app.listen(PORT, () => {
  console.log(`Nova AI is running at http://localhost:${PORT}`);
  console.log(`AI provider: Google Gemini (${MODEL})`);
});
