NOVA AI — GEMINI + GOOGLE SIGN-IN

Included:
- Gemini chat backend (keeps GEMINI_API_KEY server-side)
- Google Sign-In using Google Identity Services
- Guest mode
- Signed-in chat history saved in that browser's localStorage

IMPORTANT LIMITATION:
Saved chats in this starter build are stored in the user's browser, not a cloud database.
They will not automatically sync across devices. A persistent database is needed for that.
The Express session uses its default in-memory store, suitable only as a starter/demo.
For production, use a persistent session store and database.

SETUP:
1. Extract this ZIP and run: npm install
2. Copy .env.example to .env.
3. Add your GEMINI_API_KEY, GOOGLE_CLIENT_ID and a long random SESSION_SECRET.
4. Open public/index.html and replace YOUR_GOOGLE_CLIENT_ID with your Google Web Client ID.
   The Client ID is public. NEVER put a Google Client Secret or Gemini API key in this HTML file.
5. In Google Cloud Console, add your deployed site origin under Authorized JavaScript origins.
   For local testing, add http://localhost:3000.
6. Run: npm start
7. Open http://localhost:3000

RENDER:
Set GEMINI_API_KEY, GEMINI_MODEL, GOOGLE_CLIENT_ID, SESSION_SECRET and NODE_ENV=production
in Render's Environment settings. Set the Google Client ID placeholder in public/index.html too.
Redeploy after updating files.

SECURITY:
- Server verifies Google ID tokens with Google's official auth library.
- Never commit .env or publish API keys/secrets.
- Use HTTPS for deployed sign-in.
- For a production launch, replace the default in-memory session store and browser-only chat storage
  with persistent services.
