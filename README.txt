NOVA AI CHATBOT — SETUP

What is included:
- Real AI answers using the OpenAI Responses API.
- Input moderation before a message is sent to the AI.
- Output moderation before an answer is shown.
- Basic message length limits and per-IP rate limiting.
- API key stays on the server, not in browser code.

IMPORTANT:
An OpenAI API key and API billing/credits may be required. ChatGPT subscriptions and API billing are separate.

SETUP (Windows):
1. Install Node.js (LTS) from https://nodejs.org/
2. Extract this ZIP.
3. Open Command Prompt in the extracted nova-ai-project folder.
4. Run: npm install
5. Copy .env.example and rename the copy to .env
6. Open .env and replace your_api_key_here with your API key.
   Keep the key private. Do not send it in chat or upload the .env file.
7. Run: npm start
8. Keep that Command Prompt window open while using the chatbot.
9. Open http://localhost:3000 in your browser.

IMPORTANT FIX FOR "FAILED TO FETCH":
Do NOT double-click public/index.html or open it as a file. The browser page needs the Node.js server to answer /api/chat. Start the server with "npm start", then visit http://localhost:3000. If you are using a static website host, it cannot run this backend by itself; deploy the whole Node.js project to a Node-capable host and set the API key as a private environment variable there.

If the selected model is not available for your API account, change OPENAI_MODEL in .env to a model your account can use, then restart the server.

DEPLOYMENT:
For a public website, deploy this Node app to a Node.js hosting provider. Add OPENAI_API_KEY and OPENAI_MODEL as private environment variables in the host's settings. Never expose the key in frontend code.

SAFETY NOTE:
Moderation helps filter some unsafe content but is not perfect and cannot guarantee that every inappropriate message is blocked. The website also uses age-appropriate assistant instructions. Avoid collecting personal information from visitors.
