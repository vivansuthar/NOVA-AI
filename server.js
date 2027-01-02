
require("dotenv").config();

const express = require("express");
const path = require("path");
const session = require("express-session");
const { OAuth2Client } = require("google-auth-library");

const app = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const SESSION_SECRET = process.env.SESSION_SECRET;

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));

app.use(
  session({
    name: "nova.sid",
    secret: SESSION_SECRET || "change-this-session-secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000
    }
  })
);

app.use(express.static(path.join(__dirname, "public")));

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    provider: "Google Gemini",
    model: GEMINI_MODEL,
    googleSignIn: Boolean(GOOGLE_CLIENT_ID),
    emailProvider: "disabled"
  });
});

// Public configuration for Google Sign-In
app.get("/api/config", (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID || ""
  });
});

// Current user
app.get("/api/auth/me", (req, res) => {
  if (req.session.user) {
    return res.json({
      signedIn: true,
      user: req.session.user
    });
  }

  res.json({ signedIn: false });
});

// Google Sign-In
app.post("/api/auth/google", async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      return res.status(503).json({
        error: "Google Sign-In is not configured."
      });
    }

    const credential = req.body?.credential;

    if (!credential) {
      return res.status(400).json({
        error: "Missing Google credential."
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });

    const payload = ticket.getPayload();

    if (!payload || !payload.email_verified) {
      return res.status(401).json({
        error: "Google account verification failed."
      });
    }

    const user = {
      id: payload.sub,
      name: payload.name || "NOVA User",
      email: payload.email,
      picture: payload.picture || ""
    };

    await new Promise((resolve, reject) => {
      req.session.regenerate(err =>
        err ? reject(err) : resolve()
      );
    });

    req.session.user = user;

    await new Promise((resolve, reject) => {
      req.session.save(err =>
        err ? reject(err) : resolve()
      );
    });

    res.json({
      signedIn: true,
      user
    });

  } catch (error) {
    console.error("GOOGLE SIGN-IN ERROR:", error.message);

    res.status(401).json({
      error: "Google Sign-In failed."
    });
  }
});

// Sign out
app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: "Could not sign out."
      });
    }

    res.clearCookie("nova.sid");
    res.json({ success: true });
  });
});

// GEMINI CHAT
app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: "GEMINI_API_KEY is missing on the server."
      });
    }

    // Accept frontend messages array
    // Also support message and prompt formats
    let incoming = [];

    if (Array.isArray(req.body?.messages)) {
      incoming = req.body.messages;
    } else {
      const singleMessage =
        req.body?.message || req.body?.prompt || "";

      if (typeof singleMessage === "string") {
        incoming = [{
          role: "user",
          content: singleMessage
        }];
      }
    }

    const contents = incoming
      .filter(item =>
        item &&
        ["user", "assistant", "model"].includes(item.role) &&
        typeof item.content === "string" &&
        item.content.trim()
      )
      .slice(-20)
      .map(item => ({
        role: item.role === "assistant" ? "model" : item.role,
        parts: [{
          text: item.content.trim().slice(0, 20000)
        }]
      }));

    if (
      contents.length === 0 ||
      contents[contents.length - 1].role !== "user"
    ) {
      return res.status(400).json({
        error: "Please enter a message."
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "You are NOVA AI, a friendly, helpful AI assistant. Give clear, accurate and age-appropriate answers."
            }]
          },
          contents,
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 2048
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error(
        "GEMINI API ERROR:",
        response.status,
        data.error?.message
      );

      return res.status(502).json({
        error: data.error?.message || "Gemini API request failed."
      });
    }

    const reply = (data.candidates?.[0]?.content?.parts || [])
      .map(part => part.text || "")
      .join("")
      .trim();

    if (!reply) {
      return res.status(502).json({
        error: "Gemini returned an empty response."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("NOVA CHAT ERROR:", error);

    res.status(500).json({
      error: "NOVA AI encountered a server error."
    });
  }
});

app.listen(PORT, () => {
  console.log(`NOVA AI running on port ${PORT}`);
  console.log(`Gemini model: ${GEMINI_MODEL}`);
  console.log(
    `Google Sign-In: ${GOOGLE_CLIENT_ID ? "Enabled" : "Not configured"}`
  );
  console.log("Email OTP: Removed");
});
