
require("dotenv").config();

const express = require("express");
const path = require("path");
const session = require("express-session");
const { OAuth2Client } = require("google-auth-library");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const SESSION_SECRET = process.env.SESSION_SECRET;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

const supabase =
  SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      })
    : null;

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

function requireUser(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Please sign in with Google to use cloud chat history."
    });
  }

  next();
}

function requireDatabase(req, res, next) {
  if (!supabase) {
    return res.status(503).json({
      error: "Chat history database is not configured."
    });
  }

  next();
}

function validMessages(messages) {
  return (
    Array.isArray(messages) &&
    messages.length <= 100 &&
    messages.every(item =>
      item &&
      ["user", "assistant"].includes(item.role) &&
      typeof item.content === "string" &&
      item.content.length <= 20000
    )
  );
}

function makeTitle(messages) {
  const first = messages.find(item => item.role === "user");

  if (!first) return "New chat";

  const title = first.content.trim().replace(/\s+/g, " ");

  return title.length > 45
    ? title.slice(0, 45) + "..."
    : title || "New chat";
}

// HEALTH
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    provider: "Google Gemini",
    model: GEMINI_MODEL,
    googleSignIn: Boolean(GOOGLE_CLIENT_ID),
    chatHistory: Boolean(supabase),
    emailProvider: "disabled"
  });
});

// CONFIG
app.get("/api/config", (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID || "",
    chatHistoryEnabled: Boolean(supabase)
  });
});

// CURRENT USER
app.get("/api/auth/me", (req, res) => {
  if (req.session.user) {
    return res.json({
      signedIn: true,
      user: req.session.user
    });
  }

  res.json({ signedIn: false });
});

// GOOGLE SIGN-IN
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

    res.json({ signedIn: true, user });

  } catch (error) {
    console.error("GOOGLE SIGN-IN ERROR:", error.message);

    res.status(401).json({
      error: "Google Sign-In failed."
    });
  }
});

// SIGN OUT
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

// LIST CHATS
app.get(
  "/api/chats",
  requireUser,
  requireDatabase,
  async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("chats")
        .select("id, title, created_at, updated_at")
        .eq("user_id", req.session.user.id)
        .order("updated_at", { ascending: false })
        .limit(100);

      if (error) throw error;

      res.json({ chats: data });

    } catch (error) {
      console.error("LIST CHATS ERROR:", error.message);
      res.status(500).json({ error: "Could not load chat history." });
    }
  }
);

// CREATE CHAT
app.post(
  "/api/chats",
  requireUser,
  requireDatabase,
  async (req, res) => {
    try {
      const messages = req.body?.messages || [];

      if (!validMessages(messages)) {
        return res.status(400).json({
          error: "Invalid chat messages."
        });
      }

      const { data, error } = await supabase
        .from("chats")
        .insert({
          user_id: req.session.user.id,
          title: req.body.title || makeTitle(messages),
          messages
        })
        .select("id, title, messages, created_at, updated_at")
        .single();

      if (error) throw error;

      res.status(201).json({ chat: data });

    } catch (error) {
      console.error("CREATE CHAT ERROR:", error.message);
      res.status(500).json({ error: "Could not create chat." });
    }
  }
);

// GET ONE CHAT
app.get(
  "/api/chats/:id",
  requireUser,
  requireDatabase,
  async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("chats")
        .select("*")
        .eq("id", req.params.id)
        .eq("user_id", req.session.user.id)
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(404).json({ error: "Chat not found." });
      }

      res.json({ chat: data });

    } catch (error) {
      console.error("GET CHAT ERROR:", error.message);
      res.status(500).json({ error: "Could not open chat." });
    }
  }
);

// UPDATE CHAT
app.put(
  "/api/chats/:id",
  requireUser,
  requireDatabase,
  async (req, res) => {
    try {
      const updates = {};

      if (req.body.messages !== undefined) {
        if (!validMessages(req.body.messages)) {
          return res.status(400).json({
            error: "Invalid chat messages."
          });
        }

        updates.messages = req.body.messages;
        updates.title = makeTitle(req.body.messages);
      }

      if (req.body.title !== undefined) {
        if (
          typeof req.body.title !== "string" ||
          !req.body.title.trim() ||
          req.body.title.length > 100
        ) {
          return res.status(400).json({
            error: "Invalid chat title."
          });
        }

        updates.title = req.body.title.trim();
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({
          error: "No changes supplied."
        });
      }

      updates.updated_at = new Date().toISOString();

      const { data, error } = await supabase
        .from("chats")
        .update(updates)
        .eq("id", req.params.id)
        .eq("user_id", req.session.user.id)
        .select("id, title, messages, created_at, updated_at")
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return res.status(404).json({ error: "Chat not found." });
      }

      res.json({ chat: data });

    } catch (error) {
      console.error("UPDATE CHAT ERROR:", error.message);
      res.status(500).json({ error: "Could not update chat." });
    }
  }
);

// DELETE CHAT
app.delete(
  "/api/chats/:id",
  requireUser,
  requireDatabase,
  async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("chats")
        .delete()
        .eq("id", req.params.id)
        .eq("user_id", req.session.user.id)
        .select("id");

      if (error) throw error;

      if (!data || data.length === 0) {
        return res.status(404).json({ error: "Chat not found." });
      }

      res.json({ success: true });

    } catch (error) {
      console.error("DELETE CHAT ERROR:", error.message);
      res.status(500).json({ error: "Could not delete chat." });
    }
  }
);

// GEMINI CHAT
app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: "GEMINI_API_KEY is missing on the server."
      });
    }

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
        parts: [{ text: item.content.trim().slice(0, 20000) }]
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
      console.error("GEMINI API ERROR:", response.status, data.error?.message);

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
  console.log(`Google Sign-In: ${GOOGLE_CLIENT_ID ? "Enabled" : "Not configured"}`);
  console.log(`Supabase chat history: ${supabase ? "Enabled" : "Not configured"}`);
  console.log("Email OTP: Removed");
});
