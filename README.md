# QuizFlow Pro (v4.0.0)

A fast, resilient, multi-provider AI & offline Chrome extension (Manifest V3) that scans practice forms, marks suggested answers with a clean dark-green arc, and provides on-page explanations—built to perform smoothly on both high-speed and slow/unstable internet connections.

## Quick Download & Install (Simple 3-Step Setup)

1. **Download:** Go to the [Latest Release](../../releases/latest) and download **`QuizFlow-Pro-v4.0.0.zip`** (or click **Code → Download ZIP**).
2. **Unzip:** Extract the downloaded ZIP file into a folder on your computer.
3. **Load in Chrome / Edge / Brave:**
   - Open `chrome://extensions`
   - Turn on **Developer mode** (top-right toggle)
   - Click **Load unpacked** and select the extracted `QuizFlow-Pro` folder.

## What's New in v4.0.0

- **Multi-Provider AI Engine:** Connect to **Google Gemini**, **Groq**, **OpenAI**, **OpenRouter**, **DeepSeek**, **Ollama (Local)**, or any **Custom OpenAI-Compatible** endpoint.
- **API Key Rotation & Model Fallback:** Add multiple comma/newline-separated API keys and fallback models so rate limits (`429`) or outages automatically switch to your backup.
- **Slow & Fast Network Optimization:**
  - **Adaptive Batching:** Automatically sends larger batches (up to 4 questions) on fast connections and drops to 1 question per request with extended timeouts on slow/2G/3G networks.
  - **Smart Offline-First Knowledge Base:** Includes built-in DBMS lessons plus a custom JSON Q&A Knowledge Base with **fuzzy matching** for instant `0ms` answers even with zero internet.
- **Multi-Type & Multimodal Question Scanning:** Supports **Single-Choice (Radio)**, **Multi-Select (Checkboxes)**, **Dropdowns (`<select>`)**, **Short-Text/Fill-in-the-blank**, and **Diagram/Image questions** (sent to vision-capable models).
- **Double-Check Mode & Subject Context:** Optionally re-verify `uncertain` answers using your fallback model, and provide a Subject Hint (e.g., `DBMS, DSA, Networking`) for higher accuracy.
- **On-Page Smart Hints & Keyboard Shortcuts:**
  - Hover or click the subtle `?` badge next to any marked answer to read the explanation right on the page.
  - `Alt+Shift+S` — Start / Resume answering
  - `Alt+Shift+H` — Hide / Show marks
  - `Alt+Shift+N` — Jump to next unanswered question

## Privacy

- All API keys and custom offline Q&A entries stay in your local browser storage (`chrome.storage.local`) and are sent only to the provider you select.
- The extension never clicks, selects, or submits answers on your behalf.
