const admin = require("firebase-admin");

// Parse and fix escaped newlines in private_key
const serviceAccount = JSON.parse(process.env.FIREBASE_CREDENTIALS);

// Replace literal '\n' in the key with actual newlines
serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');

// Initialize Firebase Admin with Firestore
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const firestore = admin.firestore();

// Optional: Enable timestamps in snapshots (better date handling)
firestore.settings({ ignoreUndefinedProperties: true });

module.exports = { admin, firestore };
