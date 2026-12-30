// file: /js/forgot.js
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('forgotForm');
  const sendBtn = document.getElementById('sendBtn');
  const btnText = sendBtn.querySelector('.btn-text');
  const btnSpin = sendBtn.querySelector('.spinner-border');

  const processingModal = document.getElementById('processingModal');
  const processingTitle = document.getElementById('processingTitle');
  const processingNote = document.getElementById('processingNote');

  const successModal = document.getElementById('successModal');
  const statusToast = document.getElementById('statusToast');

  // Helpers
  function openModal(node){ node?.classList.add('open'); node?.setAttribute('aria-hidden','false'); }
  function closeModal(node){ node?.classList.remove('open'); node?.setAttribute('aria-hidden','true'); }
  function showProcessing(msg = 'Please wait...', title = 'Processing...'){
    if (processingTitle) processingTitle.textContent = title;
    if (processingNote) processingNote.textContent = msg;
    openModal(processingModal);
  }
  function hideProcessing(){ closeModal(processingModal); }
  function toast(text){
    CafeUI.notify(text ?? '', 'info');
  }

  // Intercept submit to show spinner + processing animation
  form.addEventListener('submit', () => {
    sendBtn.disabled = true;
    btnText.textContent = 'Sending...';
    btnSpin.classList.remove('d-none');
    showProcessing('Sending reset link to your email...', 'Sending...');
    // Let the form submit normally to server; overlay shows during navigation
  });

  // Handle query-string feedback from server (?success=... or ?error=...)
  (function handleQueryFeedback(){
    const url = new URL(location.href);
    const success = url.searchParams.get('success');
    const error = url.searchParams.get('error');

    if (success) {
      // Show fun success modal with balloons/confetti
      openModal(successModal);
      // Clean URL
      url.searchParams.delete('success');
      url.searchParams.delete('error');
      history.replaceState({}, '', url.pathname + url.search);
    } else if (error) {
      toast(error);
      // Clean URL
      url.searchParams.delete('success');
      url.searchParams.delete('error');
      history.replaceState({}, '', url.pathname + url.search);
    }
  })();

  // Close modals by clicking backdrop (optional)
  [processingModal, successModal].forEach(mod => {
    mod.addEventListener('click', (e) => { if (e.target === mod) closeModal(mod); });
  });

  // Safety: hide processing if the page returns with errors and the button is still visible
  window.addEventListener('pageshow', () => {
    hideProcessing();
    sendBtn.disabled = false;
    btnText.textContent = 'Send Reset Link';
    btnSpin.classList.add('d-none');
  });
});
