require("dotenv").config();

const express = require("express");
const path = require("path");
const session = require("express-session");
const { OAuth2Client } = require("google-auth-library");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-helium";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));
app.use(session({
  name: "nova.sid",
  secret: process.env.SESSION_SECRET || "replace-this-with-a-long-random-secret",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({ status: "online", provider: "Google Gemini", model: MODEL });
});

app.get("/api/auth/me", (req, res) => {
  if (!req.session.user) return res.json({ signedIn: false });
  res.json({ signedIn: true, user: req.session.user });
});

app.post("/api/auth/google", async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      return res.status(500).json({ error: "GOOGLE_CLIENT_ID is not configured on the server." });
    }
    const credential = req.body && req.body.credential;
    if (typeof credential !== "string" || !credential) {
      return res.status(400).json({ error: "Google credential is missing." });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.sub || !payload.email_verified) {
      return res.status(401).json({ error: "Google account could not be verified." });
    }

    req.session.user = {
      id: payload.sub,
      name: payload.name || "NOVA user",
      email: payload.email,
      picture: payload.picture || ""
    };

    req.session.save(err => {
      if (err) return res.status(500).json({ error: "Could not create your sign-in session." });
      res.json({ signedIn: true, user: req.session.user });
    });
  } catch (error) {
    console.error("Google sign-in error:", error.message);
    res.status(401).json({ error: "Google sign-in could not be verified. Please try again." });
  }
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: "Could not sign out." });
    res.clearCookie("nova.sid");
    res.json({ signedIn: false });
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({ error: "Missing GEMINI_API_KEY in your environment settings." });
    }
    const messages = req.body.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "Please send a message." });
    }

    const history = messages
      .filter(m => m && ["user", "assistant", "model"].includes(m.role) && typeof m.content === "string")
      .slice(-20);

    if (!history.length) return res.status(400).json({ error: "No valid messages were provided." });

    const conversation = history.map(m => {
      const role = m.role === "user" ? "User" : "Assistant";
      return `${role}: ${m.content}`;
    }).join("\n\n");

    const prompt = `You are Nova AI, a helpful, friendly AI assistant.
Give clear, accurate, age-appropriate answers. If unsure, say so.
Continue this conversation:

${conversation}

Assistant:`;

    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": API_KEY,
        "Api-Revision": "2026-05-20"
      },
      body: JSON.stringify({ model: MODEL, input: prompt })
    });

    const data = await response.json();
    if (!response.ok) {
      console.error("Gemini API error:", data);
      return res.status(response.status).json({
        error: data.error?.message || data.message || "Gemini API request failed."
      });
    }

    const reply = data.output_text ||
      data.steps?.filter(step => step.type === "model_output")
        .flatMap(step => step.content || [])
        .filter(item => item.type === "text")
        .map(item => item.text)
        .join("\n") || "";

    if (!reply) return res.status(502).json({ error: "Gemini returned an empty response." });
    res.json({ reply });
  } catch (error) {
    console.error("Nova AI server error:", error);
    res.status(500).json({ error: error.message || "Could not connect to Gemini." });
  }
});

app.listen(PORT, () => {
  console.log(`Nova AI is running at http://localhost:${PORT}`);
  console.log(`AI provider: Google Gemini (${MODEL})`);
});
