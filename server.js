
require("dotenv").config();

const express = require("express");
const path = require("path");
const session = require("express-session");
const { OAuth2Client } = require("google-auth-library");
const nodemailer = require("nodemailer");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const SESSION_SECRET = process.env.SESSION_SECRET;
const OTP_SECRET = process.env.OTP_SECRET;

if (process.env.NODE_ENV === "production") {
  if (!SESSION_SECRET) {
    throw new Error("SESSION_SECRET must be configured.");
  }

  if (!OTP_SECRET) {
    throw new Error("OTP_SECRET must be configured.");
  }
}

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));

app.use(session({
  name: "nova.sid",
  secret: SESSION_SECRET || "development-only-change-this-secret",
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

// GMAIL CONFIGURATION

const EMAIL_USER = process.env.EMAIL_USER;
const EMAIL_APP_PASSWORD = process.env.EMAIL_APP_PASSWORD;

const mailer = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  auth: {
    user: EMAIL_USER,
    pass: EMAIL_APP_PASSWORD
  },
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 20000
});

// OTP STORAGE

const otpStore = new Map();
const sendLimits = new Map();

const OTP_EXPIRY = 5 * 60 * 1000;
const RESEND_WAIT = 60 * 1000;
const MAX_ATTEMPTS = 5;

function hashOTP(email, code) {
  return crypto
    .createHmac("sha256", OTP_SECRET || "development-only")
    .update(email + ":" + code)
    .digest("hex");
}

function validEmail(email) {
  return typeof email === "string" &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function regenerateSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => {
      if (err) return reject(err);

      req.session.user = user;

      req.session.save(err => {
        if (err) return reject(err);
        resolve();
      });
    });
  });
}

// HEALTH CHECK

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    provider: "Google Gemini",
    model: MODEL,
    emailConfigured: Boolean(EMAIL_USER && EMAIL_APP_PASSWORD)
  });
});

// CURRENT USER

app.get("/api/auth/me", (req, res) => {
  if (!req.session.user) {
    return res.json({ signedIn: false });
  }

  res.json({
    signedIn: true,
    user: req.session.user
  });
});

// GOOGLE SIGN-IN

app.post("/api/auth/google", async (req, res) => {
  try {
    if (!GOOGLE_CLIENT_ID) {
      return res.status(500).json({
        error: "Google Client ID is not configured."
      });
    }

    const credential = req.body?.credential;

    if (typeof credential !== "string" || !credential) {
      return res.status(400).json({
        error: "Google credential is missing."
      });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });

    const payload = ticket.getPayload();

    if (!payload?.sub || !payload.email_verified) {
      return res.status(401).json({
        error: "Google account could not be verified."
      });
    }

    const user = {
      id: "google:" + payload.sub,
      name: payload.name || "NOVA user",
      email: payload.email,
      picture: payload.picture || ""
    };

    await regenerateSession(req, user);

    res.json({ signedIn: true, user });

  } catch (error) {
    console.error("Google sign-in error:", error.message);

    res.status(401).json({
      error: "Google sign-in could not be verified."
    });
  }
});

// SEND EMAIL OTP

app.post("/api/auth/email/send-code", async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();

    if (!validEmail(email)) {
      return res.status(400).json({
        error: "Please enter a valid email address."
      });
    }

    if (!EMAIL_USER || !EMAIL_APP_PASSWORD || !OTP_SECRET) {
      console.error("Email configuration is incomplete.");

      return res.status(500).json({
        error: "Email login is not configured on the server."
      });
    }

    const now = Date.now();
    const previous = sendLimits.get(email);

    if (previous && now - previous.lastSent < RESEND_WAIT) {
      return res.status(429).json({
        error: "Please wait before requesting another code."
      });
    }

    if (
      previous &&
      now - previous.windowStart < 60 * 60 * 1000 &&
      previous.count >= 5
    ) {
      return res.status(429).json({
        error: "Too many codes requested. Try again later."
      });
    }

    const code = crypto.randomInt(0, 1000000)
      .toString()
      .padStart(6, "0");

    // Send email first. Only save OTP after successful delivery.

    const mailResult = await mailer.sendMail({
      from: `"NOVA AI" <${EMAIL_USER}>`,
      to: email,
      subject: "Your NOVA AI verification code",

      text:
        `Your NOVA AI verification code is: ${code}\n\n` +
        `This code expires in 5 minutes.\n` +
        `If you did not request this code, ignore this email.`,

      html: `
        <div style="font-family:Arial,sans-serif;padding:25px">
          <h2>Welcome to NOVA AI</h2>
          <p>Your verification code is:</p>
          <h1 style="letter-spacing:8px">${code}</h1>
          <p>This code expires in 5 minutes.</p>
          <p>If you did not request this code, ignore this email.</p>
        </div>
      `
    });

    console.log("OTP email accepted by Gmail:", {
      messageId: mailResult.messageId,
      accepted: mailResult.accepted
    });

    otpStore.set(email, {
      hash: hashOTP(email, code),
      expiresAt: now + OTP_EXPIRY,
      attempts: 0
    });

    sendLimits.set(email, {
      lastSent: now,
      count: previous &&
        now - previous.windowStart < 60 * 60 * 1000
          ? previous.count + 1
          : 1,
      windowStart: previous &&
        now - previous.windowStart < 60 * 60 * 1000
          ? previous.windowStart
          : now
    });

    res.json({
      success: true,
      message: "Verification code sent to your email."
    });

  } catch (error) {
    // Detailed diagnostic logging. Never log passwords or OTPs.

    console.error("EMAIL ERROR DETAILS:", {
      message: error.message,
      code: error.code,
      command: error.command,
      response: error.response,
      responseCode: error.responseCode
    });

    res.status(500).json({
      error: "Could not send the verification email. Please try again."
    });
  }
});

// VERIFY EMAIL OTP

app.post("/api/auth/email/verify-code", async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();

    const code = String(req.body?.code || "").trim();

    if (!validEmail(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({
        error: "Enter a valid email and six-digit code."
      });
    }

    const saved = otpStore.get(email);

    if (!saved) {
      return res.status(400).json({
        error: "No active code found. Request a new one."
      });
    }

    if (Date.now() > saved.expiresAt) {
      otpStore.delete(email);

      return res.status(400).json({
        error: "Your code has expired. Request another one."
      });
    }

    const submittedHash = Buffer.from(hashOTP(email, code));
    const savedHash = Buffer.from(saved.hash);

    if (!crypto.timingSafeEqual(submittedHash, savedHash)) {
      saved.attempts++;

      if (saved.attempts >= MAX_ATTEMPTS) {
        otpStore.delete(email);
      }

      return res.status(400).json({
        error: "Incorrect verification code."
      });
    }

    otpStore.delete(email);

    const user = {
      id: "email:" + email,
      name: email.split("@")[0],
      email,
      picture: ""
    };

    await regenerateSession(req, user);

    res.json({
      signedIn: true,
      user
    });

  } catch (error) {
    console.error("Email verification error:", error.message);

    res.status(500).json({
      error: "Could not verify your email."
    });
  }
});

// LOGOUT

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) {
      return res.status(500).json({
        error: "Could not sign out."
      });
    }

    res.clearCookie("nova.sid");

    res.json({ signedIn: false });
  });
});

// GEMINI CHAT

app.post("/api/chat", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Missing GEMINI_API_KEY in your environment settings."
      });
    }

    const messages = req.body.messages;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        error: "Please send a message."
      });
    }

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

    const conversation = history.map(m => {
      const role = m.role === "user" ? "User" : "Assistant";
      return `${role}: ${m.content}`;
    }).join("\n\n");

    const prompt = `You are Nova AI, a helpful, friendly AI assistant.
Give clear, accurate, age-appropriate answers. If unsure, say so.
Continue this conversation:

${conversation}

Assistant:`;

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
        error: data.error?.message ||
          data.message ||
          "Gemini API request failed."
      });
    }

    const reply = data.output_text ||
      data.steps?.filter(step => step.type === "model_output")
        .flatMap(step => step.content || [])
        .filter(item => item.type === "text")
        .map(item => item.text)
        .join("\n") || "";

    if (!reply) {
      return res.status(502).json({
        error: "Gemini returned an empty response."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("Nova AI server error:", error.message);

    res.status(500).json({
      error: "Could not connect to Gemini."
    });
  }
});

// START SERVER

app.listen(PORT, () => {
  console.log(`Nova AI is running at http://localhost:${PORT}`);
  console.log(`AI provider: Google Gemini (${MODEL})`);
  console.log(`Email sender configured: ${Boolean(EMAIL_USER)}`);
});
