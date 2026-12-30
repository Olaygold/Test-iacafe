// Shared customer navigation. Static markup is bundled so menu opening never waits on a network request.
(() => {
  const host = document.querySelector('ia-navigation');
  if (!host) return;
  const key = host.dataset.page;
  host.innerHTML =
    '<header class="baytop"><div><button class="baymenu" aria-label="Open menu" aria-controls="baydrawer" aria-expanded="false"><svg aria-hidden="true" class="lucide lucide-menu" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M4 5h16" /> <path d="M4 12h16" /> <path d="M4 19h16" /> </svg></button><a href="/dashboard" class="cafe-logo"><img src="/images/cafe.svg" alt="" width="34" height="34">IA Café</a><div class="baywallet"><span id="walletHeader">—</span><a href="/fund" aria-label="Add money"><svg aria-hidden="true" class="lucide lucide-plus" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M5 12h14" /> <path d="M12 5v14" /> </svg></a></div><a class="bayavatar" href="/profile" aria-label="My profile"><svg aria-hidden="true" class="lucide lucide-user-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="8" r="5" /> <path d="M20 21a8 8 0 0 0-16 0" /> </svg></a></div></header>\n<aside class="rail"> <a class="cafe-logo" href="/dashboard"><img alt="" height="39" src="/images/cafe.svg" width="39"/>IA Café</a> <nav aria-label="Main"> <small>Workspace</small><a href="/dashboard"><svg aria-hidden="true" class="lucide lucide-layout-dashboard" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <rect height="9" rx="1" width="7" x="3" y="3"></rect> <rect height="5" rx="1" width="7" x="14" y="3"></rect> <rect height="9" rx="1" width="7" x="14" y="12"></rect> <rect height="5" rx="1" width="7" x="3" y="16"></rect></svg><span>Overview</span></a><a href="/fund"><svg aria-hidden="true" class="lucide lucide-wallet" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"></path> <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"></path></svg><span>Fund wallet</span></a><a href="/transfer"><svg aria-hidden="true" class="lucide lucide-arrow-left-right" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M8 3 4 7l4 4"></path> <path d="M4 7h16"></path> <path d="m16 21 4-4-4-4"></path> <path d="M20 17H4"></path></svg><span>Transfer</span></a><a href="/withdraw"><svg aria-hidden="true" class="lucide lucide-landmark" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M10 18v-7"></path> <path d="M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z"></path> <path d="M14 18v-7"></path> <path d="M18 18v-7"></path> <path d="M3 22h18"></path> <path d="M6 18v-7"></path></svg><span>Withdraw</span></a><a href="/transactions"><svg aria-hidden="true" class="lucide lucide-receipt-text" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M13 16H8"></path> <path d="M14 8H8"></path> <path d="M16 12H8"></path> <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"></path></svg><span>Transactions</span></a><small>Explore</small><a href="/more"><svg aria-hidden="true" class="lucide lucide-layout-grid" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <rect height="7" rx="1" width="7" x="3" y="3"></rect> <rect height="7" rx="1" width="7" x="14" y="3"></rect> <rect height="7" rx="1" width="7" x="14" y="14"></rect> <rect height="7" rx="1" width="7" x="3" y="14"></rect></svg><span>All services</span></a><a href="/refer"><svg aria-hidden="true" class="lucide lucide-gift" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M12 7v14"></path> <path d="M20 11v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8"></path> <path d="M7.5 7a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5 1 1 0 0 1 0 5"></path> <rect height="4" rx="1" width="18" x="3" y="7"></rect></svg><span>Refer &amp; earn</span></a><a href="/developer"><svg aria-hidden="true" class="lucide lucide-code-xml" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="m18 16 4-4-4-4"></path> <path d="m6 8-4 4 4 4"></path> <path d="m14.5 4-5 16"></path></svg><span>Developer API</span></a> </nav> <nav aria-label="Account" class="rail-bottom"> <a href="/support"><svg aria-hidden="true" class="lucide lucide-headphones" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"></path></svg><span>Help &amp; support</span></a><a href="/profile"><svg aria-hidden="true" class="lucide lucide-settings" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"></path> <circle cx="12" cy="12" r="3"></circle></svg><span>My profile</span></a><a href="/logout"><svg aria-hidden="true" class="lucide lucide-log-out" fill="none" height="24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85" viewbox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg"> <path d="m16 17 5-5-5-5"></path> <path d="M21 12H9"></path> <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path></svg><span>Sign out</span></a> </nav> </aside><dialog id="baydrawer" aria-label="Account menu"><div class="baydrawer-inner"><div class="baybrand"><a href="/dashboard" class="cafe-logo"><img src="/images/cafe.svg" alt="" width="34" height="34">IA Café</a><button aria-label="Close menu"><svg aria-hidden="true" class="lucide lucide-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 6 6 18" /> <path d="m6 6 12 12" /> </svg></button></div><a class="bayid" href="/profile"><b class="bayavatar"><svg aria-hidden="true" class="lucide lucide-user-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="8" r="5" /> <path d="M20 21a8 8 0 0 0-16 0" /> </svg></b><div><strong id="userNameHeader">My profile</strong><small id="userUIDDrawer"></small></div><svg aria-hidden="true" class="lucide lucide-chevron-right" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="m9 18 6-6-6-6" /> </svg></a><nav><section><h3>Wallet</h3><a href="/dashboard"><svg aria-hidden="true" class="lucide lucide-layout-dashboard" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect width="7" height="9" x="3" y="3" rx="1" /> <rect width="7" height="5" x="14" y="3" rx="1" /> <rect width="7" height="9" x="14" y="12" rx="1" /> <rect width="7" height="5" x="3" y="16" rx="1" /> </svg><span>Overview</span></a><a href="/fund"><svg aria-hidden="true" class="lucide lucide-wallet" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /> <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /> </svg><span>Add money</span></a><a href="/transfer"><svg aria-hidden="true" class="lucide lucide-send" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z" /> <path d="M20.7 3.3 9.34 14.66" /> </svg><span>Send money</span></a><a href="/withdraw"><svg aria-hidden="true" class="lucide lucide-landmark" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M10 18v-7" /> <path d="M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z" /> <path d="M14 18v-7" /> <path d="M18 18v-7" /> <path d="M3 22h18" /> <path d="M6 18v-7" /> </svg><span>Withdraw</span></a><a href="/transactions"><svg aria-hidden="true" class="lucide lucide-receipt-text" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13 16H8" /> <path d="M14 8H8" /> <path d="M16 12H8" /> <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" /> </svg><span>History</span></a></section><section><h3>Services</h3><a href="/more"><svg aria-hidden="true" class="lucide lucide-layout-grid" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect width="7" height="7" x="3" y="3" rx="1" /> <rect width="7" height="7" x="14" y="3" rx="1" /> <rect width="7" height="7" x="14" y="14" rx="1" /> <rect width="7" height="7" x="3" y="14" rx="1" /> </svg><span>All services</span></a><a href="/airtime"><svg aria-hidden="true" class="lucide lucide-smartphone" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect x="6" y="2" width="12" height="20" rx="2" ry="2" /> <path d="M12 18h.01" /> </svg><span>Buy airtime</span></a><a href="/data"><svg aria-hidden="true" class="lucide lucide-wifi" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M12 20h.01" /> <path d="M2 8.82a15 15 0 0 1 20 0" /> <path d="M5 12.859a10 10 0 0 1 14 0" /> <path d="M8.5 16.429a5 5 0 0 1 7 0" /> </svg><span>Budget Data</span></a><a href="/tv"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="2" y="6" width="20" height="15" rx="3"/><path d="m8 2 4 4 4-4M7 12v3m10-3v3"/></svg><span>Cable TV</span></a><a href="/electricity"><svg aria-hidden="true" class="lucide lucide-zap" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" /> </svg><span>Electricity</span></a><a href="/airtime-to-cash"><svg aria-hidden="true" class="lucide lucide-hand-coins" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" /> <path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" /> <path d="m2 16 6 6" /> <circle cx="16" cy="9" r="2.9" /> <circle cx="6" cy="5" r="3" /> </svg><span>Airtime to cash</span></a><a href="/epins"><svg aria-hidden="true" class="lucide lucide-ticket" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" /> <path d="M13 5v2" /> <path d="M13 17v2" /> <path d="M13 11v2" /> </svg><span>Recharge PINs</span></a><a href="/exam"><svg aria-hidden="true" class="lucide lucide-graduation-cap" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" /> <path d="M22 10v6" /> <path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5" /> </svg><span>Exam PINs</span></a><a href="/social-boost"><svg aria-hidden="true" class="lucide lucide-rocket" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /> <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" /> <path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" /> <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" /> </svg><span>Social boost</span></a><a href="/tickets"><svg aria-hidden="true" class="lucide lucide-ticket-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" /> <path d="m9 12 2 2 4-4" /> </svg><span>Event tickets</span></a></section><section><h3>Rewards</h3><a class="baylink" href="/qr"><i class="bi bi-qr-code"></i><span>QR generator</span></a><a class="baylink" href="/pricing"><i class="bi bi-tags"></i><span>Pricing</span></a><a href="/refer"><svg aria-hidden="true" class="lucide lucide-users" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /> <path d="M16 3.128a4 4 0 0 1 0 7.744" /> <path d="M22 21v-2a4 4 0 0 0-3-3.87" /> <circle cx="9" cy="7" r="4" /> </svg><span>Refer & earn</span></a><a href="/spin"><svg aria-hidden="true" class="lucide lucide-disc-3" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="12" r="10" /> <path d="M6 12c0-1.7.7-3.2 1.8-4.2" /> <circle cx="12" cy="12" r="2" /> <path d="M18 12c0 1.7-.7 3.2-1.8 4.2" /> </svg><span>Spin & win</span></a><a href="/task"><svg aria-hidden="true" class="lucide lucide-list-checks" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13 5h8" /> <path d="M13 12h8" /> <path d="M13 19h8" /> <path d="m3 17 2 2 4-4" /> <path d="m3 7 2 2 4-4" /> </svg><span>Tasks</span></a></section><section><h3>Resources</h3><a href="/pricing"><svg aria-hidden="true" class="lucide lucide-tags" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13.172 2a2 2 0 0 1 1.414.586l6.71 6.71a2.4 2.4 0 0 1 0 3.408l-4.592 4.592a2.4 2.4 0 0 1-3.408 0l-6.71-6.71A2 2 0 0 1 6 9.172V3a1 1 0 0 1 1-1z" /> <path d="M2 7v6.172a2 2 0 0 0 .586 1.414l6.71 6.71a2.4 2.4 0 0 0 3.191.193" /> <circle cx="10.5" cy="6.5" r=".5" fill="currentColor" /> </svg><span>Prices</span></a><a href="/developer"><svg aria-hidden="true" class="lucide lucide-code-xml" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="m18 16 4-4-4-4" /> <path d="m6 8-4 4 4 4" /> <path d="m14.5 4-5 16" /> </svg><span>Developer API</span></a><a href="/support"><svg aria-hidden="true" class="lucide lucide-headphones" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" /> </svg><span>Help & support</span></a><a href="/profile"><svg aria-hidden="true" class="lucide lucide-user-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="8" r="5" /> <path d="M20 21a8 8 0 0 0-16 0" /> </svg><span>My profile</span></a><a href="/about"><svg aria-hidden="true" class="lucide lucide-coffee" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M10 2v2" /> <path d="M14 2v2" /> <path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" /> <path d="M6 2v2" /> </svg><span>About IA Café</span></a><a href="/terms"><svg aria-hidden="true" class="lucide lucide-file-text" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M10 9H8" /> <path d="M16 13H8" /> <path d="M16 17H8" /> </svg><span>Terms & privacy</span></a><a href="/logout"><svg aria-hidden="true" class="lucide lucide-log-out" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="m16 17 5-5-5-5" /> <path d="M21 12H9" /> <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /> </svg><span>Sign out</span></a></section></nav></div></dialog><nav class="dock" aria-label="Main shortcuts"><a href="/dashboard"><svg aria-hidden="true" class="lucide lucide-house" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" /> <path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /> </svg><span>Home</span></a><a href="/transactions"><svg aria-hidden="true" class="lucide lucide-receipt-text" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M13 16H8" /> <path d="M14 8H8" /> <path d="M16 12H8" /> <path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z" /> </svg><span>History</span></a><a href="/more"><svg aria-hidden="true" class="lucide lucide-layout-grid" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <rect width="7" height="7" x="3" y="3" rx="1" /> <rect width="7" height="7" x="14" y="3" rx="1" /> <rect width="7" height="7" x="14" y="14" rx="1" /> <rect width="7" height="7" x="3" y="14" rx="1" /> </svg><span>Services</span></a><a href="/support"><svg aria-hidden="true" class="lucide lucide-headphones" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" /> </svg><span>Support</span></a><a href="/profile"><svg aria-hidden="true" class="lucide lucide-user-round" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" > <circle cx="12" cy="8" r="5" /> <path d="M20 21a8 8 0 0 0-16 0" /> </svg><span>Profile</span></a></nav>';
  const $ = (s) => host.querySelector(s),
    dialog = $('#baydrawer'),
    opener = $('.baymenu');
  if(key==='dashboard') {
    document.querySelector('.welcome').prepend(opener);
    $('.baytop').remove();
  }
  const account = host.querySelector('.baytop .bayavatar');
 if(account){account.setAttribute('aria-haspopup','dialog');account.setAttribute('aria-label','Account menu');account.onclick=e=>{e.preventDefault();const {link,group,dialog}=Atlas;dialog({title:'My account',content:group('a-stack',...Object.entries({'/profile':'Profile & security','/dashboard#notifications':'Notifications','/exam#library':'My PINs','/refer':'Referrals','/support':'Help & support','/logout':'Sign out'}).map(([href,title])=>link(title,href,'a-btn line'))),cancel:'Close'})}}
  const name = $('.bayid strong');
  const wallet = $('.baywallet span');
  function balanceFormat() {
    const raw = wallet.textContent.trim();
    if (!/^₦[\d,.]+$/.test(raw)) return;
    const num = Number(raw.slice(1).replaceAll(',', ''));
    if (!Number.isFinite(num)) return;
    const val = num.toLocaleString('en-NG', { currency: 'NGN', style: 'currency' });
    if (raw !== val) wallet.textContent = val;
  }
  if(wallet) new MutationObserver(balanceFormat).observe(wallet, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const initials = () => {
    let text = name.textContent.trim();
    if (text && !/loading|my profile|error/i.test(text))
      host.querySelectorAll('.bayavatar').forEach(
        (el) =>
          (el.textContent = text
            .split(/\s+/)
            .slice(0, 2)
            .map((s) => s[0])
            .join('')
            .toUpperCase()),
      );
  };
  new MutationObserver(initials).observe(name, { childList: true, subtree: true, characterData: true });
  const open = () => {
    if(dialog.open)return;
    dialog.showModal();
    dialog.scrollTop=0;
    opener.setAttribute('aria-expanded', 'true');
    $('.baybrand button').focus();
  };
  opener.addEventListener('click', open);
  $('.baybrand button').onclick = () => dialog.close();
  dialog.querySelectorAll('a').forEach(a=>a.addEventListener('click',()=>dialog.close()));
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    opener.setAttribute('aria-expanded', 'false');
    opener.focus();
  };
  const active =
    key === 'receipt'
      ? 'transactions'
      : key.startsWith('tickets/')
        ? 'tickets'
        : /^data[234]|^datack/.test(key)
          ? 'data'
          : key;
  for (const n of host.querySelectorAll('nav')) {
    const a =
      n.querySelector('a[href="/' + active + '"]') ||
      (!dialog.contains(n) && n.querySelector('a[href="/more"]'));
    if (a) a.setAttribute('aria-current', 'page');
  }
  const current = host.querySelector('.rail nav a[href="/' + active + '"]');
  if (current) host.querySelector('.rail nav a[href="/more"]')?.removeAttribute('aria-current');
  if (active === 'more') current?.setAttribute('aria-current', 'page');
  if (['bulk','schedules','giveaways','access','inbox','community','data', 'tv', 'betting', 'more', 'receipt', 'tickets/staff-accept'].includes(key))
    fetch('/api/dashboard')
      .then((r) => r.json())
      .then(({ user }) => {
        if (user) {
          name.textContent = user.full_name;
          $('#userUIDDrawer').textContent = user.uid;
          $('#walletHeader').textContent = Number(user.balance).toLocaleString('en-NG', {
            style: 'currency',
            currency: 'NGN',
          });
        }
      })
      .catch(() => {});
  document.addEventListener('DOMContentLoaded', () => {
    document.addEventListener('keydown', (event) => {
      const tile = event.target.closest('.saved-item,.network-card:not(button)');
      if (
        tile &&
        event.target === tile &&
        (event.key === 'Enter' || event.key === ' ') &&
        !event.defaultPrevented
      ) {
        event.preventDefault();
        tile.click();
      }
    });
    function enableTiles() {
      document
        .querySelectorAll('.saved-item:not([tabindex]),.network-card:not(button,[tabindex])')
        .forEach((el) => {
          el.setAttribute('role', 'button');
          el.tabIndex = 0;
        });
    }
    enableTiles();
    for (const grid of document.querySelectorAll('#plansGrid,#savedScroll'))
      new MutationObserver(enableTiles).observe(grid, { childList: true });
    const input = document.querySelector('#featureSearch');
    input?.addEventListener('input', () => {
      let total = 0;
      for (const section of document.querySelectorAll('.directory')) {
        let count = 0;
        for (const a of section.querySelectorAll('a')) {
          a.hidden = !(a.textContent + ' ' + a.pathname + ' ' + section.querySelector('h2').textContent)
            .toLowerCase()
            .includes(input.value.trim().toLowerCase());
          if (!a.hidden) count++;
        }
        section.hidden = !count;
        total += count;
      }
      document.querySelector('#noServices').hidden = total > 0;
    });
    for (const card of document.querySelectorAll('.fold .dev-card')) {
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });
    }
  });
})();
