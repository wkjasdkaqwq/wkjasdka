const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.resolve(__dirname, '../../sponsor/index.html'), 'utf8');

test('Sponsor page displays the badge sponsorship message without adding unrelated content', () => {
  assert.match(page, /<nav class="navbar" id="navbar">/);
  assert.match(page, /id="sponsorIntro"[^>]*>你可以通过赞助获得这个徽章[\s\S]*?2026 赞助者<\/span><\/p>/);
  assert.match(page, /id="sponsorDetails" aria-hidden="true"><div class="sponsor-details-row"><span>RMB 0\.01<\/span><span class="sponsor-arrow-icon" aria-hidden="true"><\/span><span class="sponsor-inline-badge" role="img" aria-label="赞助者徽章">[\s\S]*?2026 赞助者<\/span>/);
  assert.match(page, /const iconPreloadSources = \[[\s\S]*?'\/resource\/icon\/bootstrap-icons\/arrow-right\.svg'[\s\S]*?'\/resource\/icon\/fontawesome\/hand-holding-heart\.svg'[\s\S]*?'\/resource\/icon\/bootstrap-icons\/wechat\.svg'[\s\S]*?'\/resource\/icon\/bootstrap-icons\/alipay\.svg'[\s\S]*?'\/resource\/icon\/bootstrap-icons\/credit-card-fill\.svg'[\s\S]*?'\/resource\/icon\/bootstrap-icons\/dot\.svg'[\s\S]*?\];/);
  assert.match(page, /await Promise\.all\(\[[\s\S]*?iconPreloadsReady,[\s\S]*?iconFontsReady[\s\S]*?\]\);[\s\S]*?if \(loading\) loading\.style\.display = 'none'/);
  assert.match(page, /<p class="sponsor-detail-caption" id="sponsorDetailCaption">仅需 RMB 0\.01，即可获得此徽章！<\/p>/);
  assert.match(page, /id="sponsorPaymentImageStage" aria-live="polite" hidden/);
  assert.match(page, /\.sponsor-details \{[^}]*flex-direction: column;[^}]*align-items: center/);
  assert.match(page, /\.sponsor-detail-caption \{[^}]*margin: 32px 0 0/);
  assert.match(page, /\.sponsor-details-row \{[^}]*font-size: clamp\(1\.35rem, 3\.5vw, 2\.25rem\); font-weight: 650/);
  assert.match(page, /\.sponsor-detail-caption \{[^}]*font-size: 1rem; font-weight: 600/);
  assert.match(page, /\.sponsor-year-label \{[^}]*font-size: 1rem; font-weight: 600/);
  assert.match(page, /\.sponsor-details-row \{[^}]*color: #333/);
  assert.match(page, /\.sponsor-arrow-icon \{[^}]*background-color: currentColor/);
  assert.match(page, /\.sponsor-detail-year \{ color: #f28c28/);
  assert.equal((page.match(/top: calc\(var\(--sponsor-navbar-height\) \+ 16px - 5rem\)/g) || []).length, 2);
  assert.match(page, /intro\.classList\.add\('is-hidden'\)[\s\S]*details\.classList\.add\('is-active'\)/);
  assert.match(page, /transform: translate\(-50%, calc\(-50% \+ 96px\)\)/);
  assert.match(page, /\.sponsor-year-label \{ position: absolute; top: calc\(50% \+ 120px\)/);
  assert.match(page, /min-height: calc\(100dvh - 5rem\)/);
  assert.match(page, /min-height: 100dvh; overscroll-behavior-y: none/);
  assert.match(page, /background-color: #f28c28;[^}]*\/resource\/icon\/fontawesome\/hand-holding-heart\.svg/);
  assert.doesNotMatch(page, /bootstrap-icons\/gem\.svg/);
  assert.doesNotMatch(page, /id="infoCard[12]"|class="project-card"|class="projects-section"|<footer>/);
  assert.doesNotMatch(page, /getElementById\('infoCard|cardContainer/);
});

test('Sponsor sidebar keeps only the home link and separate settings button', () => {
  const sidebar = page.match(/<div class="sidebar" id="sidebar"[\s\S]*?<\/div>\s*<div class="overlay"/)[0];
  assert.match(sidebar, /href="https:\/\/liuyanlin\.wkjasdka\.net\/" class="sidebar-link" id="sidebarHomeBtn"[^>]*>[\s\S]*?主页/);
  assert.match(sidebar, /class="sidebar-settings" href="https:\/\/specialgo\.net\/preferences"/);
  assert.equal((sidebar.match(/class="sidebar-link"/g) || []).length, 1);
  assert.doesNotMatch(sidebar, /Social Platforms|Contact|Sponsor|About|scrollToTop/);
});

test('Sponsor page imports the repository button with a 36px bottom anchor and touch interactions', () => {
  assert.match(page, /href="\/resource\/template\/sponsor-button\.css\?v=20261228-payment-complete-sync-v4"/);
  assert.match(page, /<button class="animated-btn" id="sponsorExampleButton" type="button"><span class="sponsor-button-label" id="sponsorButtonLabel">获取<\/span><\/button>/);
  const buttonStyles = fs.readFileSync(path.resolve(__dirname, '../../resource/template/sponsor-button.css'), 'utf8');
  assert.match(buttonStyles, /bottom: 36px/);
  assert.match(buttonStyles, /bottom: calc\(36px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(page, /classList\.add\('is-touch-pressed'\)/);
  assert.match(page, /classList\.add\('is-highlighted'\)/);
  assert.match(page, /buttonLabel\.animate\(\s*\[\{ opacity: 1 \}, \{ opacity: 0 \}\][\s\S]*?\{ duration: delay, easing: 'ease', fill: 'forwards' \}/);
  assert.match(page, /fadeOut\.addEventListener\('finish'[\s\S]*?buttonLabel\.textContent = '继续';[\s\S]*?buttonLabel\.animate\(\s*\[\{ opacity: 0 \}, \{ opacity: 1 \}\]/);
  assert.match(page, /\{ label: '微信支付', icon: 'wechat\.svg', image: '\/sponsor\/wechat-pay\.jpeg' \}[\s\S]*\{ label: '支付宝', icon: 'alipay\.svg', image: '\/sponsor\/alipay\.jpeg' \}[\s\S]*\{ label: '信用卡', icon: 'credit-card-fill\.svg' \}/);
  assert.match(page, /image\.src = `\/resource\/icon\/bootstrap-icons\/\$\{icon\}`/);
  assert.match(page, /image\.alt = `\$\{payment\.label\}二维码`/);
  assert.match(page, /retry\.textContent = '重试'/);
  assert.match(page, /image\.src = attempts === 0 \? payment\.image : `\$\{payment\.image\}\?retry=\$\{attempts\}`/);
  assert.match(page, /image\.addEventListener\('error'[\s\S]*?图片加载失败，请重试。[\s\S]*?retry\.hidden = false/);
  assert.match(page, /const item = document\.createElement\('button'\);\s*item\.type = 'button';\s*item\.className = 'sponsor-payment-option'/);
  assert.match(page, /item\.append\(image, text\)/);
  assert.match(page, /captionFadeOut\.addEventListener\('finish'[\s\S]*?showPaymentMethods\(\);[\s\S]*?detailCaption\.animate\([\s\S]*?\[\{ opacity: 0 \}, \{ opacity: 1 \}\]/);
  assert.match(page, /const showPaymentMethods = \(\) => \{\s*hasEnteredPaymentStep = true;\s*button\.disabled = true;\s*button\.classList\.remove\('is-highlighted', 'is-touch-pressed'\);/);
  assert.match(page, /buttonLabel\.textContent = '已完成付款'/);
  assert.match(page, /hasShownPaymentMethods = true;\s*hasEnteredPaymentStep = true;\s*button\.disabled = true;[\s\S]*?buttonLabel\.animate\(\s*\[\{ opacity: 1 \}, \{ opacity: 0 \}\][\s\S]*?captionFadeOut = detailCaption\.animate/);
  assert.match(page, /captionFadeOut\.addEventListener\('finish'[\s\S]*?showPaymentMethods\(\);[\s\S]*?buttonLabel\.animate\(\s*\[\{ opacity: 0 \}, \{ opacity: 1 \}\]/);
  assert.match(page, /window\.addEventListener\('blur', startPaymentFocusLossTimer\)/);
  assert.match(page, /const waitForTwoSeconds = \(\) => \{[\s\S]*?2000 - \(Date\.now\(\) - paymentFocusLostAt\)[\s\S]*?setTimeout\(waitForTwoSeconds, 2000\)/);
  assert.match(page, /Date\.now\(\) - paymentFocusLostAt >= 2000[\s\S]*?enablePaymentCompletionButton\(\)/);
  assert.match(page, /if \(hasShownPaymentMethods\) \{\s*if \(hasCompletedPurchase\) \{\s*window\.location\.assign\('https:\/\/liuyanlin\.wkjasdka\.net\/community\/profile\/me'\);\s*return;\s*\}\s*showPurchaseComplete\(\);\s*return;/);
  assert.match(page, /title\.textContent = '你已完成购买'/);
  assert.match(page, /status\.textContent = '核对购买状态中\.\.\.'/);
  assert.match(page, /year\.textContent = '2026 赞助者'/);
  assert.match(page, /buttonLabel\.textContent = '去查看'/);
  assert.match(page, /renderVerification = \(\) => \{[\s\S]*?dots\.className = 'sponsor-purchase-complete-dots';[\s\S]*?for \(let index = 0; index < 8; index\+\+\) \{[\s\S]*?dot\.className = 'sponsor-purchase-complete-dot';[\s\S]*?dot\.style\.setProperty\('--sponsor-dot-angle', `\$\{index \* 45\}deg`\);[\s\S]*?status\.textContent = '核对购买状态中\.\.\.';[\s\S]*?verification\.append\(dots, status\);/);
  assert.match(page, /renderCompletion = \(\) => \{[\s\S]*?title\.textContent = '你已完成购买';[\s\S]*?year\.textContent = '2026 赞助者';[\s\S]*?completion\.append\(title, badge, year\);/);
  assert.match(page, /const verificationDuration = 3000 \+ Math\.floor\(Math\.random\(\) \* 6001\)/);
  assert.match(page, /verificationFadeIn\.addEventListener\('finish', beginVerificationTimer/);
  assert.match(page, /setTimeout\(enterCompletion, verificationDuration\)/);
  assert.match(page, /const verificationFadeOut = details\.animate\([\s\S]*?verificationFadeOut\.addEventListener\('finish', showFinalPanel/);
  assert.match(page, /button\.disabled = true;[\s\S]*?buttonLabel\.textContent = '核对中\.\.\.'/);
  assert.match(page, /window\.location\.assign\('https:\/\/liuyanlin\.wkjasdka\.net\/community\/profile\/me'\)/);
  assert.match(page, /fadeIn\.addEventListener\('finish', \(\) => \{ button\.disabled = false; \}/);
  assert.match(page, /\.sponsor-purchase-complete-dots \{[^}]*animation: sponsor-purchase-complete-spin 1\.8s linear infinite/);
  assert.match(page, /\.sponsor-purchase-complete-status \{[^}]*margin: 12px 0 0/);
  assert.match(page, /\.sponsor-purchase-complete-dot \{[^}]*mask: url\("\/resource\/icon\/bootstrap-icons\/dot\.svg"\)/);
  assert.match(page, /transform: translate\(-50%, -50%\) rotate\(var\(--sponsor-dot-angle\)\) translateY\(-24px\)/);
  assert.match(page, /@keyframes sponsor-purchase-complete-spin \{\s*to \{ transform: rotate\(360deg\); \}\s*\}/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.sponsor-purchase-complete-dots \{ animation: none; \}/);
  assert.match(page, /\.sponsor-purchase-complete-badge \{[^}]*margin-top: 24px/);
  assert.match(page, /\.sponsor-purchase-complete-year \{[^}]*color: #f28c28/);
  assert.match(page, /captionFadeIn\.addEventListener\('finish'[\s\S]*?querySelectorAll\('\.sponsor-payment-icon'\)[\s\S]*?\}, 500\);/);
  assert.match(page, /transform: 'translateY\(-8px\)'/);
  assert.match(page, /duration: 500, easing: 'ease-in-out'/);
  assert.match(page, /\}, index \* 350\)/);
  assert.match(page, /\.sponsor-detail-caption\.is-payment-methods \{[^}]*gap: 30px/);
  assert.match(page, /\.sponsor-payment-option \{[^}]*flex-direction: column/);
  assert.match(page, /\.sponsor-payment-option:active \{\s*transform: translate\(2px, 2px\)/);
  for (const icon of ['credit-card-fill.svg', 'alipay.svg', 'wechat.svg']) {
    assert.ok(fs.existsSync(path.resolve(__dirname, '../../resource/icon/bootstrap-icons', icon)), `${icon} should exist`);
  }
  assert.match(buttonStyles, /\.sponsor-button-label \{\s*opacity: 1;/);
  assert.doesNotMatch(buttonStyles, /\.sponsor-button-label[^}]*color:/);
  assert.match(buttonStyles, /\.animated-btn \{[\s\S]*?color: #E67E22/);
  assert.match(buttonStyles, /html\.dark-mode \.animated-btn \{[\s\S]*?color: #ffc08a/);
  assert.match(buttonStyles, /\.animated-btn:disabled[\s\S]*?background-color: #d9d9d9 !important;[\s\S]*?color: #737373 !important;[\s\S]*?pointer-events: none/);
  assert.match(buttonStyles, /transition: background-color 0\.75s ease, border-color 0\.75s ease, color 0\.75s ease !important/);
  assert.match(buttonStyles, /html\.dark-mode \.animated-btn:disabled[\s\S]*?background-color: #414141 !important;[\s\S]*?color: #aaa !important/);
});

test('Sponsor navbar restores a keyboard-accessible account avatar menu linking to the account centre', () => {
  assert.match(page, /id="siteAccountAvatarFallback"/);
  assert.match(page, /id="siteAccountAvatar"/);
  assert.match(page, /id="siteAccountMenuToggle"[^>]*aria-controls="siteAccountMenu"[^>]*aria-expanded="false"/);
  assert.match(page, /id="siteAccountMenu" role="menu"[\s\S]*?href="https:\/\/account\.specialgo\.net\/" role="menuitem">Account centre<\/a>/);
  assert.match(page, /site-account-avatar\.js\?v=/);
  assert.match(page, /community-account-menu\.js\?v=20261221-avatar-account-menu-v1/);
});
