
require("dotenv").config();

const express = require("express");
const path = require("path");
const session = require("express-session");
const { OAuth2Client } = require("google-auth-library");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const SESSION_SECRET = process.env.SESSION_SECRET;
const OTP_SECRET = process.env.OTP_SECRET || SESSION_SECRET;

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM_EMAIL =
  process.env.RESEND_FROM_EMAIL || "NOVA AI <onboarding@resend.dev>";

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.set("trust proxy", 1);

app.use(express.json({ limit: "1mb" }));

app.use(
  session({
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

const otpStore = new Map();
const sendLimits = new Map();

const OTP_EXPIRY = 5 * 60 * 1000;
const RESEND_WAIT = 60 * 1000;
const MAX_EMAILS_PER_HOUR = 5;
const MAX_OTP_ATTEMPTS = 5;

function hashOTP(email, code) {
  return crypto
    .createHmac("sha256", OTP_SECRET)
    .update(`${email.toLowerCase()}:${code}`)
    .digest("hex");
}

function validEmail(email) {
  return (
    typeof email === "string" &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  );
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

function setUserSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.user = user;
    req.session.save((err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

// HEALTH CHECK
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    provider: "Google Gemini",
    model: MODEL,
    emailProvider: "Resend"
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
      return res.status(500).json({
        error: "Google Sign-In is not configured."
      });
    }

    const { credential } = req.body;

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

    if (!payload || !payload.email || !payload.email_verified) {
      return res.status(401).json({
        error: "Google account could not be verified."
      });
    }

    const user = {
      id: payload.sub,
      name: payload.name || payload.email.split("@")[0],
      email: payload.email,
      picture: payload.picture || ""
    };

    await regenerateSession(req);
    await setUserSession(req, user);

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

// SEND EMAIL OTP
app.post("/api/auth/email/send-code", async (req, res) => {
  try {
    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    if (!validEmail(email)) {
      return res.status(400).json({
        error: "Please enter a valid email address."
      });
    }

    if (!RESEND_API_KEY) {
      return res.status(500).json({
        error: "Email login is not configured."
      });
    }

    if (!OTP_SECRET) {
      return res.status(500).json({
        error: "OTP security is not configured."
      });
    }

    const now = Date.now();
    const limits = sendLimits.get(email) || {
      timestamps: [],
      lastSentAt: 0
    };

    limits.timestamps = limits.timestamps.filter(
      (timestamp) => now - timestamp < 60 * 60 * 1000
    );

    if (now - limits.lastSentAt < RESEND_WAIT) {
      return res.status(429).json({
        error: "Please wait before requesting another code."
      });
    }

    if (limits.timestamps.length >= MAX_EMAILS_PER_HOUR) {
      return res.status(429).json({
        error: "Too many codes requested. Try again later."
      });
    }

    const code = crypto
      .randomInt(0, 1000000)
      .toString()
      .padStart(6, "0");

    const emailResponse = await fetch(
      "https://api.resend.com/emails",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: RESEND_FROM_EMAIL,
          to: [email],
          subject: "Your NOVA AI verification code",
          html: `
            <div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;padding:24px;">
              <h2>Welcome to NOVA AI</h2>
              <p>Your verification code is:</p>
              <h1 style="letter-spacing:8px;font-size:36px;">${code}</h1>
              <p>This code expires in 5 minutes.</p>
              <p>If you did not request this code, you can ignore this email.</p>
            </div>
          `,
          text: `Your NOVA AI verification code is ${code}. It expires in 5 minutes.`
        })
      }
    );

    const emailData = await emailResponse.json().catch(() => ({}));

    if (!emailResponse.ok) {
      console.error("RESEND EMAIL ERROR:", {
        status: emailResponse.status,
        message: emailData.message || emailData.error || "Unknown error"
      });

      return res.status(502).json({
        error:
          emailData.message ||
          emailData.error ||
          "Could not send verification email."
      });
    }

    otpStore.set(email, {
      hash: hashOTP(email, code),
      expiresAt: now + OTP_EXPIRY,
      attempts: 0
    });

    limits.timestamps.push(now);
    limits.lastSentAt = now;
    sendLimits.set(email, limits);

    res.json({
      success: true,
      message: "Verification code sent successfully."
    });
  } catch (error) {
    console.error("EMAIL SEND ERROR:", error.message);

    res.status(500).json({
      error: "Could not send verification email. Please try again."
    });
  }
});

// VERIFY EMAIL OTP
app.post("/api/auth/email/verify-code", async (req, res) => {
  try {
    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const code =
      typeof req.body.code === "string"
        ? req.body.code.trim()
        : "";

    if (!validEmail(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({
        error: "Invalid email or verification code."
      });
    }

    const storedOTP = otpStore.get(email);

    if (!storedOTP) {
      return res.status(400).json({
        error: "No active verification code. Request a new one."
      });
    }

    if (Date.now() > storedOTP.expiresAt) {
      otpStore.delete(email);

      return res.status(400).json({
        error: "Verification code expired. Request a new one."
      });
    }

    if (storedOTP.attempts >= MAX_OTP_ATTEMPTS) {
      otpStore.delete(email);

      return res.status(429).json({
        error: "Too many incorrect attempts. Request a new code."
      });
    }

    const submittedHash = Buffer.from(hashOTP(email, code), "hex");
    const savedHash = Buffer.from(storedOTP.hash, "hex");

    if (
      submittedHash.length !== savedHash.length ||
      !crypto.timingSafeEqual(submittedHash, savedHash)
    ) {
      storedOTP.attempts++;

      return res.status(400).json({
        error: "Incorrect verification code."
      });
    }

    otpStore.delete(email);

    const user = {
      id: `email:${email}`,
      name: email.split("@")[0],
      email,
      picture: ""
    };

    await regenerateSession(req);
    await setUserSession(req, user);

    res.json({
      signedIn: true,
      user
    });
  } catch (error) {
    console.error("OTP VERIFY ERROR:", error.message);

    res.status(500).json({
      error: "Could not verify code."
    });
  }
});

// LOGOUT
app.post("/api/auth/logout", (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      return res.status(500).json({
        error: "Could not log out."
      });
    }

    res.clearCookie("connect.sid");

    res.json({ success: true });
  });
});

// GEMINI CHAT
app.post("/api/chat", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Gemini API is not configured."
      });
    }

    const prompt =
      typeof req.body.message === "string"
        ? req.body.message.trim()
        : typeof req.body.prompt === "string"
          ? req.body.prompt.trim()
          : "";

    if (!prompt) {
      return res.status(400).json({
        error: "Please enter a message."
      });
    }

    if (prompt.length > 20000) {
      return res.status(400).json({
        error: "Message is too long."
      });
    }

    const geminiResponse = await fetch(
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

    const data = await geminiResponse.json().catch(() => ({}));

    if (!geminiResponse.ok) {
      console.error("GEMINI ERROR:", {
        status: geminiResponse.status,
        message: data.error?.message || "Gemini request failed"
      });

      return res.status(502).json({
        error: data.error?.message || "Gemini could not respond."
      });
    }

    let reply = data.output_text;

    if (!reply && Array.isArray(data.steps)) {
      reply = data.steps
        .flatMap((step) => step.content || [])
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");
    }

    if (!reply) {
      reply = "I couldn't generate a response. Please try again.";
    }

    res.json({ reply });
  } catch (error) {
    console.error("GEMINI CHAT ERROR:", error.message);

    res.status(500).json({
      error: "Something went wrong while contacting NOVA AI."
    });
  }
});

// START SERVER
app.listen(PORT, () => {
  console.log(`NOVA AI is running on port ${PORT}`);
  console.log(`AI Provider: Google Gemini (${MODEL})`);
  console.log("Email Provider: Resend");
});
