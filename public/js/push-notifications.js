/**
 * IA-Café Push Notification Manager
 * Handles subscription, unsubscription, and permission management
 */

class IACafePushManager {
  constructor(apiBaseUrl = window.location.origin) {
    this.apiBaseUrl = apiBaseUrl;
    this.swRegistration = null;
    this.isSubscribed = false;
    this.subscription = null;
  }

  /**
   * Initialize push manager - call on page load
   */
  async init() {
    if (!this.isSupported()) {
      console.log('Push notifications not supported in this browser');
      return false;
    }

    try {
      // Wait for service worker to be ready
      this.swRegistration = await navigator.serviceWorker.ready;

      // Check existing subscription
      const existingSub = await this.swRegistration.pushManager.getSubscription();

      if (existingSub) {
        this.isSubscribed = true;
        this.subscription = existingSub;
        console.log('Already subscribed to push notifications');

        // Sync with server
        await this.syncSubscriptionWithServer(existingSub);
      }

      return true;
    } catch (error) {
      console.error('Push initialization failed:', error);
      return false;
    }
  }

  /**
   * Request permission and subscribe to push notifications
   * @param {string} segment - User segment (e.g., 'customers', 'vendors', 'all')
   */
  async subscribe(segment = 'customers') {
    try {
      // Check permission
      const permission = await Notification.requestPermission();

      if (permission !== 'granted') {
        throw new Error('Notification permission denied by user');
      }

      // Get VAPID public key from server
      const vapidKey = await this.getVapidPublicKey();
      const convertedKey = this.urlBase64ToUint8Array(vapidKey);

      // Subscribe to push manager
      const subscription = await this.swRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: convertedKey
      });

      // Save to backend
      await this.saveSubscriptionToServer(subscription, segment);

      this.isSubscribed = true;
      this.subscription = subscription;

      console.log('Successfully subscribed to push notifications');
      return subscription;

    } catch (error) {
      console.error('Failed to subscribe:', error);
      throw error;
    }
  }

  /**
   * Unsubscribe from push notifications
   */
  async unsubscribe() {
    try {
      const subscription = await this.swRegistration.pushManager.getSubscription();

      if (!subscription) {
        console.log('No active subscription found');
        return;
      }

      // Unsubscribe from browser
      await subscription.unsubscribe();

      // Remove from server
      await this.deleteSubscriptionFromServer(subscription.endpoint);

      this.isSubscribed = false;
      this.subscription = null;

      console.log('Successfully unsubscribed from push notifications');
    } catch (error) {
      console.error('Failed to unsubscribe:', error);
      throw error;
    }
  }

  /**
   * Get VAPID public key from server
   */
  async getVapidPublicKey() {
    const response = await fetch(`${this.apiBaseUrl}/api/vapid-public-key`);

    if (!response.ok) {
      throw new Error('Failed to get VAPID key');
    }

    const data = await response.json();
    return data.publicKey;
  }

  /**
   * Save subscription to backend database
   */
  async saveSubscriptionToServer(subscription, segment) {
    const response = await fetch(`${this.apiBaseUrl}/api/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        subscription: subscription,
        segment: segment,
        userAgent: navigator.userAgent,
        platform: this.detectPlatform(),
        timestamp: new Date().toISOString()
      })
    });

    if (!response.ok) {
      throw new Error('Failed to save subscription to server');
    }

    return response.json();
  }

  /**
   * Sync existing subscription with server (for re-verification)
   */
  async syncSubscriptionWithServer(subscription) {
    return this.saveSubscriptionToServer(subscription, 'customers');
  }

  /**
   * Delete subscription from server
   */
  async deleteSubscriptionFromServer(endpoint) {
    const response = await fetch(`${this.apiBaseUrl}/api/unsubscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        endpoint: endpoint
      })
    });

    return response.json();
  }

  /**
   * Check if push is supported
   */
  static isSupported() {
    return 'serviceWorker' in navigator &&
           'PushManager' in window &&
           'Notification' in window;
  }

  /**
   * Get current subscription status
   */
  getStatus() {
    return {
      isSubscribed: this.isSubscribed,
      isSupported: IACafePushManager.isSupported(),
      permission: Notification.permission
    };
  }

  /**
   * Detect platform for analytics
   */
  detectPlatform() {
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) return 'android';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac/i.test(ua)) return 'mac';
    return 'unknown';
  }

  /**
   * Convert base64 to Uint8Array for VAPID key
   */
  urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
      .replace(/\-/g, '+')
      .replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }
}

// ==================== UI INTEGRATION ====================

/**
 * Initialize push notifications on page load
 */
let pushManager;

document.addEventListener('DOMContentLoaded', async () => {
  pushManager = new IACafePushManager();
  await pushManager.init();

  // Update UI based on status
  updatePushUI();
});

/**
 * Update UI elements based on subscription status
 */
function updatePushUI() {
  const status = pushManager.getStatus();

  // Find buttons (add these IDs to your HTML)
  const enableBtn = document.getElementById('enable-notifications');
  const disableBtn = document.getElementById('disable-notifications');
  const statusText = document.getElementById('notification-status');

  if (enableBtn) {
    enableBtn.style.display = status.isSubscribed ? 'none' : 'block';
    enableBtn.disabled = !status.isSupported || status.permission === 'denied';
  }

  if (disableBtn) {
    disableBtn.style.display = status.isSubscribed ? 'block' : 'none';
  }

  if (statusText) {
    if (status.permission === 'denied') {
      statusText.textContent = 'Notifications blocked. Enable in browser settings.';
      statusText.className = 'text-danger';
    } else if (status.isSubscribed) {
      statusText.textContent = 'Notifications enabled';
      statusText.className = 'text-success';
    } else {
      statusText.textContent = 'Notifications disabled';
      statusText.className = 'text-muted';
    }
  }
}

/**
 * Enable notifications (call from button click)
 */
async function enableNotifications(segment = 'customers') {
  try {
    await pushManager.subscribe(segment);
    updatePushUI();
    showToast('Notifications enabled successfully!', 'success');
  } catch (error) {
    showToast('Failed to enable notifications: ' + error.message, 'error');
  }
}

/**
 * Disable notifications (call from button click)
 */
async function disableNotifications() {
  try {
    await pushManager.unsubscribe();
    updatePushUI();
    showToast('Notifications disabled', 'info');
  } catch (error) {
    showToast('Failed to disable notifications', 'error');
  }
}

/**
 * Simple toast notification
 */
function showToast(message, type = 'info') {
  // Use your existing toast system or create one
  if (window.showToast) {
    window.showToast(message, type);
  } else {
    Atlas.toast(message);
  }
}

// Expose globally for onclick handlers
window.enableNotifications = enableNotifications;
window.disableNotifications = disableNotifications;
window.pushManager = pushManager;
