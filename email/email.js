
/**
 * email.js — Full working Resend API integration for IA Café
 * 
 * Fixes:
 *  - Removed invalid "text" field (causing Invalid literal value error)
 *  - Includes safe error handling and clear console logs
 *  - Supports environment-based API key usage
 */

const axios = require("axios");

/**
 * Send an email using Resend API
 * @param {Object} options
 * @param {string} options.to - Recipient email address
 * @param {string} options.subject - Email subject
 * @param {string} options.html - HTML content for the email
 * @param {string} [options.tag] - Optional tag for tracking (e.g. "password-reset")
 */
async function sendEmail({ to, subject, html, tag }) {
  try {
    // ====== SETUP ======
    const API_KEY = process.env.RESEND_API_KEY;
    if (!API_KEY) throw new Error("❌ Missing RESEND_API_KEY");

    const payload = {
      from: "IA Café <support@iacafe.com.ng>",  // must be verified on Resend
      to: Array.isArray(to) ? to : [to],
      subject,
      html,
    };

    if (tag) payload.tags = [tag]; // Only include tags if passed

    // ====== LOG PAYLOAD ======
    console.log("///////////////////////////////////////////////////////////");
    console.log("📤 Final Resend Payload:", JSON.stringify(payload, null, 2));

    // ====== SEND REQUEST ======
    const response = await axios.post("https://api.resend.com/emails", payload, {
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      timeout: 20000, // 20 seconds safety timeout
    });

    console.log("✅ Email sent successfully via Resend!");
    console.log("📬 Response:", response.data);
    return response.data;

  } catch (error) {
    console.error("❌ Email send failed!");

    // Log full error info
    if (error.response) {
      console.error("Resend API Error:", error.response.data);
      throw new Error(
        error.response.data?.message || "Resend API error occurred."
      );
    } else {
      console.error("Error message:", error.message);
      throw new Error("Failed to send email: " + error.message);
    }
  }
}

module.exports = { sendEmail };
