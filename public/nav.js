(function () {
  // --- STYLES INJECT ---
  const style = document.createElement("style");
  style.textContent = `
  :root {
    --brand: #9333ea;
    --accent: #ffd700;
    --glass: rgba(255,255,255,.08);
    --card-shadow: rgba(0,0,0,0.2);
  }
  body { padding-bottom: 90px; }
  .glass { background: var(--glass); backdrop-filter: blur(12px); border-radius: 1rem; }
  .header-bar {
    background: rgba(255,255,255,0.05);
    backdrop-filter: blur(15px);
    border-radius: 1rem 1rem 0 0;
    padding: 1rem 1.5rem;
    margin-bottom: 1rem;
    display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap;
    box-shadow:0 8px 20px rgba(0,0,0,0.3);
    color:white;
  }
  .header-left button { border:none; background:transparent; color:white; font-size:1.5rem; }
  .header-center .username { font-size:1.2rem; font-weight:700; color:var(--accent); margin:0; cursor:pointer;}
  .header-center .greeting { font-size:.85rem; color:#ddd; margin:0; }
  .balance-badge {
    background:linear-gradient(135deg,#ffd700,#ffbf00);
    color:#000; padding:.4rem .8rem; border-radius:50px; font-weight:700; font-size:.9rem;
    box-shadow:0 4px 12px rgba(0,0,0,0.3);
  }
  .fund-btn {
    background:linear-gradient(135deg,#ff9f43,#ff6b6b);
    color:white; font-weight:600; border-radius:1rem;
    padding:.4rem 1rem; display:flex; align-items:center; gap:.4rem;
    box-shadow:0 3px 8px rgba(0,0,0,0.3); text-decoration:none;
  }
  .navbar-bottom {
    position:fixed; bottom:0; left:0; right:0;
    background:var(--glass); backdrop-filter:blur(12px);
    border-top:1px solid rgba(255,255,255,.15);
    z-index:1030; display:flex; justify-content:space-around; padding:.6rem 0;
  }
  .navbar-bottom .nav-link {
    color:white !important; display:flex; flex-direction:column; align-items:center;
    font-size:.75rem; text-decoration:none;
  }
  .navbar-bottom .nav-link i { font-size:1.25rem; margin-bottom:.2rem; }
  .navbar-bottom .nav-link.active, .navbar-bottom .nav-link:hover { color:var(--accent)!important; }
  .offcanvas { background: linear-gradient(135deg,#7f00ff,#e100ff); color:white; }
  .offcanvas ul { list-style:none; padding-left:0; }
  .offcanvas ul li a { display:flex; align-items:center; gap:.6rem; padding:.5rem 1rem; color:white; text-decoration:none; border-radius:.4rem;}
  .offcanvas ul li a:hover { background:rgba(255,255,255,.1); color:var(--accent); }
  `;
  document.head.appendChild(style);

  // --- HEADER + OFFCANVAS + NAVBAR HTML ---
  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
  <!-- Offcanvas Menu -->
  <div class="offcanvas offcanvas-start" id="userDrawer">
    <div class="offcanvas-header">
      <h5 class="offcanvas-title">Menu</h5>
      <button type="button" class="btn-close btn-close-white" data-bs-dismiss="offcanvas"></button>
    </div>
    <div class="offcanvas-body">
      <h6>Quick Actions</h6>
      <ul>
        <li><a href="#"><i class="bi bi-wallet2"></i> Fund Wallet</a></li>
        <li><a href="#"><i class="bi bi-arrow-left-right"></i> Transfer</a></li>
        <li><a href="#"><i class="bi bi-phone"></i> Buy Airtime</a></li>
        <li><a href="#"><i class="bi bi-receipt"></i> Pay Bills</a></li>
      </ul>
      <h6>Account</h6>
      <ul>
        <li><a href="#"><i class="bi bi-person"></i> Profile</a></li>
        <li><a href="#"><i class="bi bi-gear"></i> Settings</a></li>
        <li><a href="#"><i class="bi bi-box-arrow-right"></i> Logout</a></li>
      </ul>
    </div>
  </div>

  <!-- Header -->
  <header class="header-bar">
    <div class="header-left">
      <button data-bs-toggle="offcanvas" data-bs-target="#userDrawer"><i class="bi bi-list"></i></button>
    </div>
    <div class="header-center">
      <p class="username">IA Café VTU</p>
      <p class="greeting" id="greetingText">Good day!</p>
    </div>
    <div class="header-right">
      <span class="balance-badge">₦0.00</span>
      <a href="#" class="fund-btn ms-2"><i class="bi bi-plus-circle"></i> Fund</a>
    </div>
  </header>

  <!-- Bottom Navbar -->
  <nav class="navbar-bottom">
    <a href="#" class="nav-link active"><i class="bi bi-house-door"></i>Home</a>
    <a href="#" class="nav-link"><i class="bi bi-wallet2"></i>Wallet</a>
    <a href="#" class="nav-link"><i class="bi bi-clock-history"></i>Transactions</a>
    <a href="#" class="nav-link"><i class="bi bi-person"></i>Profile</a>
    <a href="#" class="nav-link"><i class="bi bi-gear"></i>Settings</a>
  </nav>
  `;
  document.body.prepend(wrapper);

  // --- GREETING LOGIC ---
  const hour = new Date().getHours();
  const greet =
    hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  document.getElementById("greetingText").textContent = greet + "!";
})();
