/**
 * IA-Café Cache Buster
 * Add this to your HTML files to auto-refresh on new deployments
 */
(function() {
  const STORAGE_KEY = 'ia_build_hash';
  
  async function checkForUpdates() {
    try {
      const res = await fetch('/api/build-hash', { cache: 'no-store' });
      const data = await res.json();
      
      const storedHash = localStorage.getItem(STORAGE_KEY);
      
      if (storedHash && storedHash !== data.hash) {
        console.log('🔄 New version detected, refreshing...');
        localStorage.setItem(STORAGE_KEY, data.hash);
        
        // Clear all caches
        if ('caches' in window) {
          const names = await caches.keys();
          await Promise.all(names.map(name => caches.delete(name)));
        }
        
        // Hard refresh
        window.location.reload(true);
      } else if (!storedHash) {
        localStorage.setItem(STORAGE_KEY, data.hash);
      }
    } catch (e) {
      console.warn('Cache check failed:', e);
    }
  }
  
  // Check on page load
  if (document.readyState === 'complete') {
    checkForUpdates();
  } else {
    window.addEventListener('load', checkForUpdates);
  }
  
  // Check every 5 minutes
  setInterval(checkForUpdates, 5 * 60 * 1000);
})();
