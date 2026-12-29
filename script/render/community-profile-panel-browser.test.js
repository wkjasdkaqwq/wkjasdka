const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const home = fs.readFileSync(path.join(root, 'community.html'), 'utf8');
const styleBlocks = [...home.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map(match => match[0]).join('\n');
const browser = process.env.CHROMIUM_PATH || spawnSync('which', ['chromium'], { encoding: 'utf8' }).stdout?.trim() || '';

test('profile tab panels are visually exclusive in a real browser, including all current and future badges', { skip: !browser && 'Chromium is not installed' }, () => {
    assert.ok(styleBlocks.includes('.community-profile-badges-panel.has-badges'), 'expected to test the actual Community styles');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-panel-display-'));
    const file = path.join(temp, 'fixture.html');
    const markup = `<!doctype html><html lang="en"><head>${styleBlocks}</head><body>
      <div class="community-profile-layout">
        <section class="community-profile-tab-panel community-profile-posts-section" data-profile-tab-panel="feed">Posts</section>
        <section class="community-profile-tab-panel community-profile-badges-panel has-badges" data-profile-tab-panel="badge" hidden>
          <span class="community-profile-badge community-profile-badge-organization">Organization</span>
          <span class="community-profile-badge community-profile-badge-official">Verified</span>
          <span class="future-badge">Future badge</span>
        </section>
        <section class="community-profile-tab-panel community-profile-info-panel" data-profile-tab-panel="description" hidden>Info</section>
      </div>
      <pre id="result"></pre>
      <script>
        const panels = [...document.querySelectorAll('[data-profile-tab-panel]')];
        const badgePanel = panels.find(panel => panel.dataset.profileTabPanel === 'badge');
        const snapshots = [];
        function snapshot(theme, step) {
          const display = Object.fromEntries(panels.map(panel => [panel.dataset.profileTabPanel, getComputedStyle(panel).display]));
          const badgeRects = [...badgePanel.children].map(badge => badge.getClientRects().length);
          snapshots.push({ theme, step, display, badgeRects });
        }
        function select(tag) {
          for (const panel of panels) panel.hidden = panel.dataset.profileTabPanel !== tag;
        }
        for (const theme of ['light', 'dark']) {
          document.documentElement.classList.toggle('dark-mode', theme === 'dark');
          select('feed'); snapshot(theme, 'feed');
          select('badge'); snapshot(theme, 'badge');
          select('description'); snapshot(theme, 'description');
          select('feed'); snapshot(theme, 'feed-again');
          badgePanel.classList.remove('has-badges');
          snapshot(theme, 'empty-feed');
          select('badge'); snapshot(theme, 'empty-badge');
          badgePanel.classList.add('has-badges');
        }
        document.getElementById('result').textContent = encodeURIComponent(JSON.stringify(snapshots));
      </script></body></html>`;
    try {
        fs.writeFileSync(file, markup);
        const result = spawnSync(browser, [
            '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
            '--disable-background-networking', `--user-data-dir=${path.join(temp, 'browser')}`,
            '--dump-dom', pathToFileURL(file).href
        ], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
        assert.equal(result.status, 0, `Chromium failed: ${result.error || result.stderr}`);
        const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
        assert.ok(match, `browser did not return results: ${result.stderr}`);
        const snapshots = JSON.parse(decodeURIComponent(match[1]));
        assert.equal(snapshots.length, 12);
        for (const snapshot of snapshots) {
            const isBadge = snapshot.step === 'badge' || snapshot.step === 'empty-badge';
            const isFeed = snapshot.step === 'feed' || snapshot.step === 'feed-again' || snapshot.step === 'empty-feed';
            assert.equal(snapshot.display.badge, isBadge ? (snapshot.step === 'empty-badge' ? 'grid' : 'flex') : 'none', `${snapshot.theme} ${snapshot.step}: Badge panel`);
            assert.equal(snapshot.display.feed === 'none', !isFeed, `${snapshot.theme} ${snapshot.step}: Feed panel`);
            assert.equal(snapshot.display.description === 'none', snapshot.step !== 'description', `${snapshot.theme} ${snapshot.step}: Description panel`);
            assert.ok(snapshot.badgeRects.every(count => isBadge ? count > 0 : count === 0), `${snapshot.theme} ${snapshot.step}: badge children visibility`);
        }
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
});

test('actual profile renderer keeps its Badge panel hidden on Feed after tab clicks', { skip: !browser && 'Chromium is not installed', timeout: 30000 }, async () => {
    const main = home.match(/<main id="mainContent"[\s\S]*?<\/main>/)?.[0]?.replace(' inert', ' style="display: flex"');
    assert.ok(main, 'expected the actual Community main markup');
    const feedScript = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
    assert.ok(!feedScript.includes('</script>'), 'the renderer must be safe to embed in the fixture');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-profile-integration-'));
    const markup = `<!doctype html><html lang="en"><head>${styleBlocks}</head><body>${main}
      <pre id="result"></pre>
      <script>
        window.badgeDismissListeners = new Set();
        const addDocumentListener = document.addEventListener.bind(document);
        const removeDocumentListener = document.removeEventListener.bind(document);
        document.addEventListener = function(type, listener, options) {
          if (['dismissOnOutsidePointer', 'dismissOnOutsideFocus'].includes(listener?.name)) badgeDismissListeners.add(listener);
          return addDocumentListener(type, listener, options);
        };
        document.removeEventListener = function(type, listener, options) {
          badgeDismissListeners.delete(listener);
          return removeDocumentListener(type, listener, options);
        };
        window.sponsorBadgeByHandle = { wkjasdkaqwq: true, 'sponsor-test': true };
        window.fetch = async function(input) {
          const url = new URL(input, location.origin);
          const profileHandle = decodeURIComponent(url.pathname.split('/').pop() || '');
          const post = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'wkjasdkaqwq', handle: 'wkjasdkaqwq', author: 'cwkjasdka', content: 'A profile update', createdAt: '2026-12-01T12:00:00Z', likeCount: 0, dislikeCount: 0, commentCount: 0, viewCount: 0 };
          const data = url.pathname.includes('/posts/profile/')
            ? { success: true, username: profileHandle, handle: profileHandle, nickname: profileHandle, description: '', avatarUrl: null, hasSponsorBadge: window.sponsorBadgeByHandle[profileHandle] === true }
            : { success: true, posts: [post], viewer: { username: 'viewer', handle: 'viewer-community' }, nextCursor: null };
          return { ok: true, status: 200, json: async () => data };
        };
      </script>
      <script>${feedScript}</script>
      <script>
        const result = document.getElementById('result');
        let attempts = 0;
        async function verifyWhenLoaded() {
          const layout = document.querySelector('.community-profile-layout');
          const card = layout && layout.querySelector('.community-profile-posts .community-home-post');
          if (!card && attempts++ < 100) return setTimeout(verifyWhenLoaded, 20);
          try {
            if (!card) throw new Error('profile post was not rendered');
            const badge = layout.querySelector('.community-profile-badges-panel');
            const feed = layout.querySelector('.community-profile-posts-section');
            const info = layout.querySelector('.community-profile-info-panel');
            const future = document.createElement('span');
            future.textContent = 'Future badge';
            badge.append(future);
            const snapshots = [];
            const details = [];
            function snapshot(step) {
              function sizeOf(element) {
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return [rect.width, rect.height];
              }
              const avatarBadge = card.querySelector('.community-home-post-avatar-link .community-home-avatar-badge-slot .community-profile-badge-official');
              const nameRow = card.querySelector('.community-home-post-name-row');
              const organization = nameRow.querySelector('.community-inline-organization-badge');
              const author = nameRow.querySelector('.community-home-post-author');
              snapshots.push({ step, tag: new URL(location.href).searchParams.get('tag'),
                badgeDisplay: getComputedStyle(badge).display, feedDisplay: getComputedStyle(feed).display,
                infoDisplay: getComputedStyle(info).display, badgeRects: [...badge.children].map(child => child.getClientRects().length),
                avatarBadgePresent: Boolean(avatarBadge), avatarBadgeRects: avatarBadge ? avatarBadge.getClientRects().length : 0,
                postOrganizationBadgeCount: card.querySelectorAll('.community-inline-organization-badge').length,
                organizationBeforeNickname: Boolean(organization && [...nameRow.children].indexOf(organization) < [...nameRow.children].indexOf(author)),
                organizationRects: organization ? organization.getClientRects().length : 0,
                panelBadgeSizes: [...badge.querySelectorAll('.community-profile-badge')].map(sizeOf),
                panelCommunityBadgeCount: badge.querySelectorAll('.community-profile-badge-community').length,
                panelMembershipBadgeCount: badge.querySelectorAll('.community-profile-badge-membership').length,
                panelCommunityBadgeTop: badge.querySelector('.community-profile-badge-community')?.getBoundingClientRect().top ?? null,
                panelCommunityBadgeLeft: badge.querySelector('.community-profile-badge-community')?.getBoundingClientRect().left ?? null,
                panelMembershipBadgeTop: badge.querySelector('.community-profile-badge-membership')?.getBoundingClientRect().top ?? null,
                panelMembershipBadgeLeft: badge.querySelector('.community-profile-badge-membership')?.getBoundingClientRect().left ?? null,
                panelMembershipBadgeBottom: badge.querySelector('.community-profile-badge-membership')?.getBoundingClientRect().bottom ?? null,
                panelOfficialBadgeTop: badge.querySelector('.community-profile-badge-official')?.getBoundingClientRect().top ?? null,
                panelOfficialBadgeBottom: badge.querySelector('.community-profile-badge-official')?.getBoundingClientRect().bottom ?? null,
                postCommunityBadgeCount: card.querySelectorAll('.community-profile-badge-community').length,
                panelOrgIconSize: sizeOf(badge.querySelector('.community-profile-badge-organization-icon')),
                panelVerifiedIconSize: sizeOf(badge.querySelector('.community-profile-badge-official .community-profile-badge-icon')),
                panelMembershipIconSize: sizeOf(badge.querySelector('.community-profile-badge-membership-icon')),
                panelMembershipIconBackground: getComputedStyle(badge.querySelector('.community-profile-badge-membership-icon')).backgroundImage,
                profileAvatarSlotSize: sizeOf(layout.querySelector('.community-profile-avatar-badge-slot')),
                postAvatarSlotSize: sizeOf(card.querySelector('.community-home-avatar-badge-slot')),
                postOrganizationSize: sizeOf(organization) });
            }
            function click(tag) { layout.querySelector('[data-profile-tag="' + tag + '"]').click(); }
            const waitForDetail = () => new Promise(resolve => setTimeout(resolve, 340));
            const waitForAnimations = () => new Promise(resolve => setTimeout(resolve, 0));
            function detailAnimations(currentBadge) {
              const currentDetail = badge.querySelector('.community-profile-badge-detail');
              return [currentBadge.getAnimations()[0], ...['background', 'title', 'description'].map(name => currentDetail?.querySelector('.community-profile-badge-detail-' + name)?.getAnimations()[0])].filter(Boolean);
            }
            async function finishClosing(currentBadge) {
              const animations = detailAnimations(currentBadge);
              for (const animation of animations) animation.finish();
              await waitForAnimations();
            }
            function settleDirection(animation) {
              const currentTime = animation.currentTime;
              animation.pause();
              animation.currentTime = currentTime;
            }
            snapshot('initial-feed');
            click('badge'); snapshot('badge');
            const membershipBadge = badge.querySelector('.community-profile-badge-membership');
            const membershipBadgeParent = membershipBadge.parentElement;
            const membershipOriginalRect = membershipBadge.getBoundingClientRect();
            const openingIcon = membershipBadge.querySelector('.community-profile-badge-icon');
            const originalIconRect = openingIcon.getBoundingClientRect();
            const communityBadge = badge.querySelector('.community-profile-badge-community');
            const communityBadgeOriginalRect = communityBadge.getBoundingClientRect();
            membershipBadge.click();
            const openingDetail = badge.querySelector('.community-profile-badge-detail');
            const openingBackground = openingDetail.querySelector('.community-profile-badge-detail-background');
            const openingTitle = openingDetail.querySelector('.community-profile-badge-detail-title');
            const openingDescription = openingDetail.querySelector('.community-profile-badge-detail-description');
            const openingProgress = { iconRects: [], cardClipPaths: [], cardOpacities: [], titleOpacities: [], textEdges: [], originalIconRect: [originalIconRect.left, originalIconRect.top, originalIconRect.width, originalIconRect.height] };
            function sampleOpeningProgress() {
              const iconRect = openingIcon.getBoundingClientRect();
              openingProgress.iconRects.push([iconRect.left, iconRect.top, iconRect.width, iconRect.height]);
              openingProgress.cardClipPaths.push(getComputedStyle(openingBackground).clipPath);
              openingProgress.cardOpacities.push(parseFloat(getComputedStyle(openingBackground).opacity));
              openingProgress.titleOpacities.push(parseFloat(getComputedStyle(openingTitle).opacity));
            }
            const iconAnimation = membershipBadge.getAnimations()[0];
            const cardAnimation = openingBackground.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-in');
            const titleAnimation = openingTitle.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-copy-in');
            const descriptionAnimation = openingDescription.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-copy-in');
            if (!iconAnimation || !cardAnimation || !titleAnimation || !descriptionAnimation) throw new Error('the badge, detail card and text should start their animations together');
            const durations = [iconAnimation.effect.getTiming().duration, cardAnimation.effect.getTiming().duration, titleAnimation.effect.getTiming().duration, descriptionAnimation.effect.getTiming().duration];
            iconAnimation.pause();
            cardAnimation.pause();
            titleAnimation.pause();
            descriptionAnimation.pause();
            for (const currentTime of [0, 80, 160, 300]) {
              iconAnimation.currentTime = currentTime;
              cardAnimation.currentTime = currentTime;
              titleAnimation.currentTime = currentTime;
              descriptionAnimation.currentTime = currentTime;
              sampleOpeningProgress();
            }
            function clippedEdges(element) {
              const rect = element.getBoundingClientRect();
              const clip = getComputedStyle(element).clipPath;
              const values = [...clip.matchAll(/(-?[0-9]+(?:[.][0-9]+)?)px/g)].map(match => Number(match[1]));
              if (!values.length) throw new Error('text must have a pixel-based clip path: ' + clip);
              const right = values.length === 1 ? values[0] : values[1];
              const bottom = values.length < 3 ? values[0] : values[2];
              return { left: rect.left, top: rect.top, right: rect.right - right, bottom: rect.bottom - bottom, clip };
            }
            for (const currentTime of [0, 15, 30, 60, 80, 160, 300]) {
              cardAnimation.currentTime = currentTime;
              titleAnimation.currentTime = currentTime;
              descriptionAnimation.currentTime = currentTime;
              const rect = openingBackground.getBoundingClientRect();
              const progress = parseFloat(getComputedStyle(openingBackground).opacity);
              openingProgress.textEdges.push({ time: currentTime, cardRight: rect.left + 64 + (rect.width - 64) * progress,
                cardBottom: rect.top + 64 + (rect.height - 64) * progress, title: clippedEdges(openingTitle), description: clippedEdges(openingDescription),
                titleOpacity: parseFloat(getComputedStyle(openingTitle).opacity), descriptionOpacity: parseFloat(getComputedStyle(openingDescription).opacity) });
            }
            iconAnimation.play();
            cardAnimation.play();
            titleAnimation.play();
            descriptionAnimation.play();
            details.push({ kind: 'simultaneous-opening', active: membershipBadge.classList.contains('is-detail-active'), cardPresent: Boolean(openingDetail), cardAnimation: getComputedStyle(openingBackground).animationName, durations, ...openingProgress });
            await waitForDetail();
            let detail = badge.querySelector('.community-profile-badge-detail');
            const detailRect = detail.getBoundingClientRect();
            const communityBadgeRect = communityBadge.getBoundingClientRect();
            details.push({ kind: 'membership', open: Boolean(detail), title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent,
              iconSize: (() => { const icon = detail?.querySelector('.community-profile-badge-detail-art .community-profile-badge-icon'); const style = icon && getComputedStyle(icon); return style ? [parseFloat(style.width), parseFloat(style.height)] : null; })(),
              position: getComputedStyle(detail).position, sameFlowParent: detail?.parentElement === membershipBadgeParent,
              sameBadgeInCard: detail?.querySelector('.community-profile-badge') === membershipBadge,
              detailPosition: [detailRect.left, detailRect.top],
              expectedExpandedPosition: [membershipOriginalRect.left - membershipOriginalRect.width * .175, membershipOriginalRect.top - membershipOriginalRect.height * .175],
              placeholderPosition: (() => { const rect = badge.querySelector('.community-profile-badge-detail-placeholder')?.getBoundingClientRect(); return rect ? [rect.width, rect.height] : null; })(),
              careBadgePositionBefore: [communityBadgeOriginalRect.left, communityBadgeOriginalRect.top],
              careBadgePositionAfter: [communityBadgeRect.left, communityBadgeRect.top],
              cardOverlaysCareBadge: detailRect.left <= communityBadgeRect.left && detailRect.right >= communityBadgeRect.left && detailRect.top <= communityBadgeRect.top && detailRect.bottom >= communityBadgeRect.top,
              badgeExpanded: membershipBadge.getAttribute('aria-expanded'), active: membershipBadge.classList.contains('is-detail-active'),
              animationName: getComputedStyle(detail.querySelector('.community-profile-badge-detail-background')).animationName });
            for (const animation of detailAnimations(membershipBadge)) animation.finish();
            membershipBadge.click();
            const closingAnimations = detailAnimations(membershipBadge);
            const closingWasVisible = Boolean(badge.querySelector('.community-profile-badge-detail')) && membershipBadge.parentElement !== membershipBadgeParent;
            closingAnimations.forEach(settleDirection);
            const closingRates = closingAnimations.map(animation => animation.playbackRate);
            const reverseSamples = [];
            for (const currentTime of [300, 220, 140, 0]) {
              closingAnimations.forEach(animation => { animation.currentTime = currentTime; });
              const rect = openingIcon.getBoundingClientRect();
              const backgroundRect = openingBackground.getBoundingClientRect();
              const opacity = parseFloat(getComputedStyle(openingBackground).opacity);
              const careRect = communityBadge.getBoundingClientRect();
              reverseSamples.push({ icon: [rect.left, rect.top, rect.width, rect.height], cardOpacity: opacity,
                cardRight: backgroundRect.left + 64 + (backgroundRect.width - 64) * opacity,
                cardBottom: backgroundRect.top + 64 + (backgroundRect.height - 64) * opacity,
                title: clippedEdges(openingTitle), description: clippedEdges(openingDescription),
                carePosition: [careRect.left, careRect.top] });
            }
            closingAnimations.forEach(animation => animation.finish());
            await waitForAnimations();
            details.push({ kind: 'membership-close', closed: !badge.querySelector('.community-profile-badge-detail'), restored: membershipBadge.parentElement === membershipBadgeParent, badgeExpanded: membershipBadge.getAttribute('aria-expanded'), closingWasVisible, closingRates, reverseSamples });
            const verifiedBadge = badge.querySelector('.community-profile-badge-official');
            verifiedBadge.click();
            await waitForDetail();
            detail = badge.querySelector('.community-profile-badge-detail');
            details.push({ kind: 'verified', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent });
            verifiedBadge.click();
            await finishClosing(verifiedBadge);
            const organizationBadge = badge.querySelector('.community-profile-badge-organization');
            const organizationIcon = organizationBadge.querySelector('.community-profile-badge-organization-icon');
            const originalOrganizationRect = organizationIcon.getBoundingClientRect();
            organizationBadge.click();
            detail = badge.querySelector('.community-profile-badge-detail');
            const organizationAnimation = organizationBadge.getAnimations()[0];
            const organizationBackground = detail?.querySelector('.community-profile-badge-detail-background');
            const organizationTitle = detail?.querySelector('.community-profile-badge-detail-title');
            const organizationDescription = detail?.querySelector('.community-profile-badge-detail-description');
            const organizationCardAnimation = organizationBackground?.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-in');
            const organizationTitleAnimation = organizationTitle?.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-copy-in');
            const organizationDescriptionAnimation = organizationDescription?.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-copy-in');
            if (!organizationAnimation || !organizationCardAnimation || !organizationTitleAnimation || !organizationDescriptionAnimation) throw new Error('the organization icon, detail card and text should animate together; active badge: ' + detail?.querySelector('.community-profile-badge')?.className);
            organizationAnimation.pause();
            organizationCardAnimation.pause();
            organizationTitleAnimation.pause();
            organizationDescriptionAnimation.pause();
            const organizationIconRects = [];
            const organizationTextEdges = [];
            for (const currentTime of [0, 80, 160]) {
              organizationAnimation.currentTime = currentTime;
              organizationCardAnimation.currentTime = currentTime;
              organizationTitleAnimation.currentTime = currentTime;
              organizationDescriptionAnimation.currentTime = currentTime;
              const rect = organizationIcon.getBoundingClientRect();
              organizationIconRects.push([rect.left, rect.top, rect.width, rect.height]);
              const cardRect = organizationBackground.getBoundingClientRect();
              const progress = parseFloat(getComputedStyle(organizationBackground).opacity);
              organizationTextEdges.push({ time: currentTime, cardRight: cardRect.left + 64 + (cardRect.width - 64) * progress,
                cardBottom: cardRect.top + 64 + (cardRect.height - 64) * progress, title: clippedEdges(organizationTitle), description: clippedEdges(organizationDescription) });
            }
            organizationAnimation.currentTime = 300;
            organizationCardAnimation.currentTime = 300;
            organizationTitleAnimation.currentTime = 300;
            organizationDescriptionAnimation.currentTime = 300;
            details.push({ kind: 'organization', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent,
              iconSize: (() => { const rect = organizationIcon?.getBoundingClientRect(); return rect ? [rect.width, rect.height] : null; })(), iconRects: organizationIconRects,
              originalIconRect: [originalOrganizationRect.left, originalOrganizationRect.top, originalOrganizationRect.width, originalOrganizationRect.height], textEdges: organizationTextEdges });
            organizationBadge.click();
            await finishClosing(organizationBadge);
            const careBadge = badge.querySelector('.community-profile-badge-community');
            careBadge.click();
            await waitForDetail();
            detail = badge.querySelector('.community-profile-badge-detail');
            details.push({ kind: 'care', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent });
            careBadge.click();
            await finishClosing(careBadge);
            const keyboardBadge = badge.querySelector('.community-profile-badge-membership');
            keyboardBadge.focus();
            keyboardBadge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            const keyboardOpened = Boolean(badge.querySelector('.community-profile-badge-detail'));
            const focusedWhenOpened = document.activeElement === keyboardBadge;
            keyboardBadge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            const closingHasFocus = Boolean(badge.querySelector('.community-profile-badge-detail')) && document.activeElement === keyboardBadge && keyboardBadge.getAttribute('aria-expanded') === 'false';
            await finishClosing(keyboardBadge);
            details.push({ kind: 'keyboard-open-close', opened: keyboardOpened, closed: !badge.querySelector('.community-profile-badge-detail'), restored: keyboardBadge.parentElement === membershipBadgeParent, badgeExpanded: keyboardBadge.getAttribute('aria-expanded'), focusedWhenOpened, closingHasFocus, focusedWhenClosed: document.activeElement === keyboardBadge });
            membershipBadge.click();
            const interruptedAnimation = membershipBadge.getAnimations()[0];
            careBadge.click();
            settleDirection(interruptedAnimation);
            const queued = badge.querySelector('.community-profile-badge-detail .community-profile-badge') === membershipBadge && interruptedAnimation.playbackRate < 0;
            await finishClosing(membershipBadge);
            const switched = badge.querySelector('.community-profile-badge-detail .community-profile-badge') === careBadge;
            const firstRestored = membershipBadge.parentElement === membershipBadgeParent && membershipBadge.getAttribute('aria-expanded') === 'false';
            const singleDetail = badge.querySelectorAll('.community-profile-badge-detail').length === 1 && badge.querySelectorAll('.community-profile-badge-detail-placeholder').length === 1;
            const oldAnimationCancelled = interruptedAnimation.playState === 'idle';
            careBadge.click();
            await finishClosing(careBadge);
            details.push({ kind: 'rapid-switch-close', queued, switched, firstRestored, singleDetail, oldAnimationCancelled, closed: !badge.querySelector('.community-profile-badge-detail'), noPlaceholder: !badge.querySelector('.community-profile-badge-detail-placeholder') });
            membershipBadge.click();
            const interruptedDetail = badge.querySelector('.community-profile-badge-detail');
            const interruptedParts = detailAnimations(membershipBadge);
            interruptedParts.forEach(animation => { animation.pause(); animation.currentTime = 150; });
            const beforeClosing = openingIcon.getBoundingClientRect();
            membershipBadge.click();
            const afterClosing = openingIcon.getBoundingClientRect();
            interruptedParts.forEach(settleDirection);
            const reverseDuringOpening = interruptedParts.every(animation => animation.playbackRate < 0);
            interruptedParts.forEach(animation => { animation.pause(); animation.currentTime = 100; });
            const beforeReopening = openingIcon.getBoundingClientRect();
            membershipBadge.click();
            const afterReopening = openingIcon.getBoundingClientRect();
            interruptedParts.forEach(settleDirection);
            const reopenedRates = interruptedParts.map(animation => animation.playbackRate);
            const resumed = badge.querySelector('.community-profile-badge-detail') === interruptedDetail && interruptedParts.every(animation => animation.playbackRate > 0) && membershipBadge.getAttribute('aria-expanded') === 'true';
            interruptedParts.forEach(animation => animation.finish());
            await waitForAnimations();
            const remainedOpen = badge.querySelector('.community-profile-badge-detail') === interruptedDetail;
            membershipBadge.focus();
            membershipBadge.click();
            careBadge.focus();
            await finishClosing(membershipBadge);
            details.push({ kind: 'reverse-interruption', reverseDuringOpening, resumed, remainedOpen, reopenedRates,
              closeJump: [afterClosing.left - beforeClosing.left, afterClosing.top - beforeClosing.top, afterClosing.width - beforeClosing.width],
              reopenJump: [afterReopening.left - beforeReopening.left, afterReopening.top - beforeReopening.top, afterReopening.width - beforeReopening.width],
              focusStayedOnCare: document.activeElement === careBadge, closed: !badge.querySelector('.community-profile-badge-detail') });

            membershipBadge.focus();
            membershipBadge.click();
            detail = badge.querySelector('.community-profile-badge-detail');
            detailAnimations(membershipBadge).forEach(animation => animation.finish());
            const activeListeners = badgeDismissListeners.size;
            const innerButton = document.createElement('button');
            detail.append(innerButton);
            innerButton.focus();
            const insideFocusPreserved = membershipBadge.getAttribute('aria-expanded') === 'true' && document.activeElement === innerButton;
            const detailText = detail.querySelector('.community-profile-badge-detail-description');
            detailText.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
            await waitForAnimations();
            detailText.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            innerButton.blur();
            const insidePointerPreserved = membershipBadge.getAttribute('aria-expanded') === 'true' && badge.querySelector('.community-profile-badge-detail') === detail;
            await waitForAnimations();
            careBadge.focus();
            const outsideFocusStartedClosing = membershipBadge.getAttribute('aria-expanded') === 'false';
            await finishClosing(membershipBadge);
            details.push({ kind: 'focus-dismissal', activeListeners, insideFocusPreserved, insidePointerPreserved, outsideFocusStartedClosing,
              closed: !badge.querySelector('.community-profile-badge-detail'), focusStayedOutside: document.activeElement === careBadge, listenersAfterClose: badgeDismissListeners.size });

            membershipBadge.focus();
            membershipBadge.click();
            detailAnimations(membershipBadge).forEach(animation => animation.finish());
            careBadge.focus();
            const directFocusOut = membershipBadge.getAttribute('aria-expanded') === 'false';
            await finishClosing(membershipBadge);
            membershipBadge.click();
            detailAnimations(membershipBadge).forEach(animation => animation.finish());
            document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
            const outsidePointerStartedClosing = membershipBadge.getAttribute('aria-expanded') === 'false';
            await finishClosing(membershipBadge);
            details.push({ kind: 'outside-dismissal', directFocusOut, outsidePointerStartedClosing,
              closed: !badge.querySelector('.community-profile-badge-detail'), listenersAfterClose: badgeDismissListeners.size });

            membershipBadge.focus();
            membershipBadge.click();
            detailAnimations(membershipBadge).forEach(animation => animation.finish());
            careBadge.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
            careBadge.focus();
            careBadge.click();
            await finishClosing(membershipBadge);
            const pointerSwitched = badge.querySelector('.community-profile-badge-detail .community-profile-badge') === careBadge;
            const pointerFocusStayed = document.activeElement === careBadge;
            careBadge.click();
            await finishClosing(careBadge);
            membershipBadge.click();
            detailAnimations(membershipBadge).forEach(animation => animation.finish());
            careBadge.click();
            document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
            await finishClosing(membershipBadge);
            details.push({ kind: 'pointer-switch', pointerSwitched, pointerFocusStayed,
              outsideCancelsPending: !badge.querySelector('.community-profile-badge-detail'), listenersAfterClose: badgeDismissListeners.size });

            membershipBadge.click();
            click('feed');
            details.push({ kind: 'hide-cleanup', closed: !badge.querySelector('.community-profile-badge-detail'),
              restored: membershipBadge.parentElement === membershipBadgeParent, listenersAfterHide: badgeDismissListeners.size });
            click('badge');
            click('description'); snapshot('description');
            click('feed'); snapshot('feed-again');
            document.documentElement.classList.add('dark-mode');
            snapshot('dark-feed');
            click('badge'); snapshot('dark-badge');
            click('feed'); snapshot('dark-feed-again');
            click('badge');
            membershipBadge.click();
            history.pushState({}, '', '/community?tab=feed');
            window.dispatchEvent(new PopStateEvent('popstate'));
            const removedOldPanel = !badge.isConnected;
            const listenersAfterLeaving = badgeDismissListeners.size;
            const cleanedOldPanel = !badge.querySelector('.community-profile-badge-detail') && membershipBadge.parentElement === membershipBadgeParent;
            history.pushState({}, '', '/community/profile/@wkjasdkaqwq?tag=badge');
            window.dispatchEvent(new PopStateEvent('popstate'));
            const rebuiltBadgePanel = document.querySelector('.community-profile-badges-panel');
            const rebuiltBadge = rebuiltBadgePanel?.querySelector('.community-profile-badge-membership');
            rebuiltBadge?.click();
            const rebuiltCanOpen = rebuiltBadge?.getAttribute('aria-expanded') === 'true' && badgeDismissListeners.size === 2;
            document.querySelector('[data-profile-tag="feed"]')?.click();
            details.push({ kind: 'spa-cleanup', removedOldPanel, cleanedOldPanel, listenersAfterLeaving, rebuiltCanOpen,
              listenersAfterRebuiltHide: badgeDismissListeners.size });
            history.pushState({}, '', '/community/profile/@sponsor-test?tag=badge');
            window.dispatchEvent(new PopStateEvent('popstate'));
            let sponsorBadge = null;
            for (let attempt = 0; attempt < 50; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 10));
              sponsorBadge = document.querySelector('.community-profile-badges-panel .community-profile-badge-community[data-sponsor-award="true"]');
              if (sponsorBadge) break;
            }
            sponsorBadge?.click();
            const sponsorBadgeResult = {
              rendered: Boolean(sponsorBadge),
              panelVisible: Boolean(sponsorBadge && !sponsorBadge.closest('.community-profile-badges-panel').hidden),
              opensDetails: sponsorBadge?.getAttribute('aria-expanded') === 'true'
            };
            window.sponsorBadgeByHandle.wkjasdkaqwq = false;
            history.pushState({}, '', '/community/profile/@wkjasdkaqwq?tag=badge');
            window.dispatchEvent(new PopStateEvent('popstate'));
            const legacyPanel = document.querySelector('.community-profile-badges-panel');
            let legacyRow = legacyPanel?.querySelector('.community-profile-badges-community-row');
            if (!legacyRow && legacyPanel) {
              legacyRow = document.createElement('div');
              legacyRow.className = 'community-profile-badges-community-row';
              legacyPanel.append(legacyRow);
            }
            const legacyBadge = document.createElement('span');
            legacyBadge.className = 'community-profile-badge community-profile-badge-community';
            legacyBadge.dataset.badgeCategory = 'community';
            legacyRow?.append(legacyBadge);
            const legacyNameBadge = document.createElement('span');
            legacyNameBadge.className = 'community-profile-badge community-profile-badge-community community-profile-badge-community-name';
            document.querySelector('.community-profile-name-row')?.prepend(legacyNameBadge);
            await new Promise(resolve => setTimeout(resolve, 50));
            const legacyCacheCleanup = {
              panelBadgeRemoved: !legacyBadge.isConnected,
              nicknameBadgeRemoved: !legacyNameBadge.isConnected,
              membershipPreserved: Boolean(legacyPanel?.querySelector('.community-profile-badge-membership')),
              panelStillHasBadges: legacyPanel?.classList.contains('has-badges') === true
            };
            details.push({ kind: 'legacy-sponsor-cache-cleanup', ...legacyCacheCleanup });
            result.textContent = encodeURIComponent(JSON.stringify({ snapshots, details, sponsorBadge: sponsorBadgeResult }));
          } catch (error) { result.textContent = encodeURIComponent(JSON.stringify({ error: String(error.stack || error) })); }
        }
        setTimeout(verifyWhenLoaded, 50);
      </script></body></html>`;
    const server = http.createServer((request, response) => {
        if (request.url.startsWith('/community/profile/@wkjasdkaqwq')) {
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end(markup);
        } else {
            response.writeHead(404);
            response.end();
        }
    });
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}/community/profile/@wkjasdkaqwq?tag=feed`;
        const result = await new Promise((resolve, reject) => {
            const child = spawn(browser, [
                '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
                '--disable-background-networking', '--virtual-time-budget=5000',
                `--user-data-dir=${path.join(temp, 'browser')}`, '--dump-dom', url
            ]);
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', data => { stdout += data; });
            child.stderr.on('data', data => { stderr += data; });
            child.on('error', reject);
            child.on('close', status => resolve({ status, stdout, stderr }));
        });
        assert.equal(result.status, 0, `Chromium failed: ${result.stderr}`);
        const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
        assert.ok(match, `browser did not return results: ${result.stderr}`);
        const data = JSON.parse(decodeURIComponent(match[1]));
        assert.equal(data.error, undefined, data.error);
        assert.equal(data.snapshots.length, 7);
        const { iconRects, originalIconRect, cardClipPaths, cardOpacities, titleOpacities, textEdges, ...openingDetails } = data.details[0];
        assert.deepEqual(openingDetails, { kind: 'simultaneous-opening', active: true, cardPresent: true, cardAnimation: 'community-profile-badge-detail-in', durations: [300, 300, 300, 300] });
        assert.ok(iconRects[0].every((value, index) => Math.abs(value - originalIconRect[index]) < .1), `badge must start at its original position and size: ${iconRects[0]} vs ${originalIconRect}`);
        assert.ok(iconRects[0][2] < iconRects[1][2] && iconRects[1][2] < iconRects[2][2] && Math.abs(iconRects[3][2] - 42) < .1, `badge icon should grow continuously during card reveal: ${JSON.stringify(iconRects)}`);
        assert.ok(cardClipPaths[0] !== cardClipPaths[1] && cardClipPaths[1] !== cardClipPaths[2], `card reveal should progress continuously with the icon: ${cardClipPaths}`);
        assert.ok(cardOpacities[0] === 0 && cardOpacities[1] > 0 && cardOpacities[2] > cardOpacities[1] && cardOpacities[3] === 1, `card should appear while the badge enlarges: ${cardOpacities}`);
        assert.ok(titleOpacities[0] === 0 && titleOpacities[1] > 0 && titleOpacities[2] > titleOpacities[1] && titleOpacities[3] === 1, `description title should appear while the badge enlarges: ${titleOpacities}`);
        for (const sample of textEdges) {
            for (const name of ['title', 'description']) {
                const text = sample[name];
                assert.ok(Math.abs(text.right - sample.cardRight) < .2 && Math.abs(text.bottom - sample.cardBottom) < .2,
                    `${name} clip must follow the visible card at ${sample.time}ms: ${JSON.stringify(sample)}`);
            }
        }
        assert.equal(textEdges[1].titleOpacity, 0, 'title does not appear in the first instant of card expansion');
        assert.equal(textEdges[1].descriptionOpacity, 0, 'description does not appear in the first instant of card expansion');
        assert.ok(textEdges[0].title.right <= textEdges[0].title.left && textEdges[0].description.bottom <= textEdges[0].description.top,
            'title and description must be clipped until the expanding card reaches them');
        const { iconSize, position, sameFlowParent, sameBadgeInCard, detailPosition, expectedExpandedPosition, placeholderPosition, careBadgePositionBefore, careBadgePositionAfter, cardOverlaysCareBadge, ...membershipDetails } = data.details[1];
        assert.deepEqual(membershipDetails, {
            kind: 'membership', open: true, title: 'Community Member',
            description: 'This badge recognises this account as a member of the community.',
            badgeExpanded: 'true', active: true, animationName: 'community-profile-badge-detail-in'
        });
        assert.equal(position, 'absolute', 'the detail card should be anchored over the clicked badge position');
        assert.equal(sameFlowParent, true, 'the detail card should be anchored to the badge layout parent');
        assert.equal(sameBadgeInCard, true, 'the clicked badge itself should move into the card at its upper-left');
        assert.ok(detailPosition.every((value, index) => Math.abs(value - expectedExpandedPosition[index]) < 1), `card should begin exactly at the enlarged badge coordinates: ${detailPosition} versus ${expectedExpandedPosition}`);
        assert.deepEqual(placeholderPosition, [24, 24], 'the invisible flow placeholder should preserve only the original badge slot');
        assert.ok(careBadgePositionAfter.every((value, index) => Math.abs(value - careBadgePositionBefore[index]) < 0.5), 'other badges should keep their original position while the card overlays them');
        assert.equal(cardOverlaysCareBadge, true, 'the detail card should normally cover badges underneath its anchored area');
        assert.ok(iconSize.every(size => size >= 40 && size <= 42), `detail badge icon should enlarge to about 42px: ${iconSize}`);
        const { closingRates, reverseSamples, ...closingDetails } = data.details[2];
        assert.deepEqual(closingDetails, { kind: 'membership-close', closed: true, restored: true, badgeExpanded: 'false', closingWasVisible: true });
        assert.deepEqual(closingRates, [-1.2, -1.2, -1.2, -1.2], 'badge, card and both text animations should reverse together at a slightly faster speed');
        assert.ok(reverseSamples.every((sample, index) => index === 0 || (sample.icon[2] < reverseSamples[index - 1].icon[2] && sample.cardOpacity < reverseSamples[index - 1].cardOpacity && sample.cardRight < reverseSamples[index - 1].cardRight && sample.cardBottom < reverseSamples[index - 1].cardBottom)), `card and badge should shrink together: ${JSON.stringify(reverseSamples)}`);
        assert.ok(reverseSamples.at(-1).icon.every((value, index) => Math.abs(value - originalIconRect[index]) < .1), `badge must return to its original position and size: ${reverseSamples.at(-1).icon} vs ${originalIconRect}`);
        for (const sample of reverseSamples) {
            for (const name of ['title', 'description']) {
                assert.ok(Math.abs(sample[name].right - sample.cardRight) < .2 && Math.abs(sample[name].bottom - sample.cardBottom) < .2, `closing ${name} remains clipped to the card: ${JSON.stringify(sample)}`);
            }
            assert.ok(sample.carePosition.every((value, index) => Math.abs(value - careBadgePositionBefore[index]) < .5), 'other badges stay in place during closing');
        }
        assert.equal(data.details[3].kind, 'verified');
        assert.equal(data.details[3].title, 'Echo Verified');
        assert.equal(data.details[3].description, 'This account has been officially verified by Echo.');
        const { iconRects: organizationIconRects, originalIconRect: originalOrganizationRect, textEdges: organizationTextEdges, ...organizationDetails } = data.details[4];
        assert.deepEqual(organizationDetails, { kind: 'organization', title: 'Echo Organization', description: 'This badge identifies this account as part of the Echo organization.', iconSize: [42, 42] });
        assert.ok(organizationIconRects[0].every((value, index) => Math.abs(value - originalOrganizationRect[index]) < .1), `organization badge must start at its original position: ${organizationIconRects[0]} vs ${originalOrganizationRect}`);
        assert.ok(organizationIconRects[0][2] < organizationIconRects[1][2] && organizationIconRects[1][2] < organizationIconRects[2][2] && organizationIconRects[2][2] < 42, `organization icon should grow continuously with its card: ${JSON.stringify(organizationIconRects)}`);
        for (const sample of organizationTextEdges) {
            for (const name of ['title', 'description']) {
                assert.ok(Math.abs(sample[name].right - sample.cardRight) < .2 && Math.abs(sample[name].bottom - sample.cardBottom) < .2,
                    `organization ${name} clip must follow the visible card at ${sample.time}ms: ${JSON.stringify(sample)}`);
            }
        }
        assert.deepEqual(data.details[5], { kind: 'care', title: '2026 Sponsor', description: 'Awarded to members whose sponsorship supports the community and helps it continue to grow.' });
        assert.deepEqual(data.details[6], { kind: 'keyboard-open-close', opened: true, closed: true, restored: true, badgeExpanded: 'false', focusedWhenOpened: true, closingHasFocus: true, focusedWhenClosed: true });
        assert.deepEqual(data.details[7], { kind: 'rapid-switch-close', queued: true, switched: true, firstRestored: true, singleDetail: true, oldAnimationCancelled: true, closed: true, noPlaceholder: true });
        const { closeJump, reopenJump, reopenedRates, ...interruption } = data.details[8];
        assert.deepEqual(interruption, { kind: 'reverse-interruption', reverseDuringOpening: true, resumed: true, remainedOpen: true, focusStayedOnCare: true, closed: true });
        assert.deepEqual(reopenedRates, [1, 1, 1, 1], 'reopening restores the normal opening speed for every animation');
        assert.ok(closeJump.every(value => Math.abs(value) < .1), `closing during opening must not jump: ${closeJump}`);
        assert.ok(reopenJump.every(value => Math.abs(value) < .1), `reopening during closing must not jump: ${reopenJump}`);
        assert.deepEqual(data.details[9], { kind: 'focus-dismissal', activeListeners: 2, insideFocusPreserved: true, insidePointerPreserved: true,
            outsideFocusStartedClosing: true, closed: true, focusStayedOutside: true, listenersAfterClose: 0 });
        assert.deepEqual(data.details[10], { kind: 'outside-dismissal', directFocusOut: true, outsidePointerStartedClosing: true, closed: true, listenersAfterClose: 0 });
        assert.deepEqual(data.details[11], { kind: 'pointer-switch', pointerSwitched: true, pointerFocusStayed: true, outsideCancelsPending: true, listenersAfterClose: 0 });
        assert.deepEqual(data.details[12], { kind: 'hide-cleanup', closed: true, restored: true, listenersAfterHide: 0 });
        assert.deepEqual(data.details[13], { kind: 'spa-cleanup', removedOldPanel: true, cleanedOldPanel: true, listenersAfterLeaving: 0, rebuiltCanOpen: true, listenersAfterRebuiltHide: 0 });
        assert.deepEqual(data.sponsorBadge, { rendered: true, panelVisible: true, opensDetails: true }, 'async profile API sponsor status renders an interactive badge in the Badge panel');
        assert.deepEqual(data.details[14], { kind: 'legacy-sponsor-cache-cleanup', panelBadgeRemoved: true, nicknameBadgeRemoved: true,
            membershipPreserved: true, panelStillHasBadges: true }, 'a false profile API state removes legacy unmarked sponsor badges without removing membership badges');
        for (const snapshot of data.snapshots) {
            const isBadge = snapshot.tag === 'badge';
            const isFeed = snapshot.tag === 'feed';
            assert.equal(snapshot.badgeDisplay, isBadge ? 'flex' : 'none', `${snapshot.step}: Badge panel`);
            assert.equal(snapshot.feedDisplay === 'none', !isFeed, `${snapshot.step}: Feed panel`);
            assert.equal(snapshot.infoDisplay === 'none', snapshot.tag !== 'description', `${snapshot.step}: Description panel`);
            assert.equal(snapshot.avatarBadgePresent, true, `${snapshot.step}: verified badge belongs on the profile post avatar`);
            assert.equal(snapshot.avatarBadgeRects > 0, isFeed, `${snapshot.step}: post avatar badge visibility follows the Feed tab`);
            assert.equal(snapshot.postOrganizationBadgeCount, 1, `${snapshot.step}: profile post organization logo`);
            assert.equal(snapshot.organizationBeforeNickname, true, `${snapshot.step}: organization logo precedes the post nickname`);
            assert.equal(snapshot.organizationRects > 0, isFeed, `${snapshot.step}: organization logo visibility follows the Feed tab`);
            assert.equal(snapshot.badgeRects.length, 4, `${snapshot.step}: official badges, community row, and future badge`);
            assert.equal(snapshot.panelCommunityBadgeCount, 1, `${snapshot.step}: one community award is present in the Badge panel`);
            assert.equal(snapshot.panelMembershipBadgeCount, 1, `${snapshot.step}: one membership badge is present in the Badge panel`);
            assert.equal(snapshot.postCommunityBadgeCount, 0, `${snapshot.step}: community award stays out of profile posts`);
            assert.ok(snapshot.badgeRects.every(count => isBadge ? count > 0 : count === 0), `${snapshot.step}: badge visibility`);
            if (isBadge) {
                assert.deepEqual(snapshot.panelBadgeSizes, [[24, 24], [24, 24], [24, 24], [24, 24]], `${snapshot.step}: every badge in the panel is 24px`);
                assert.ok(snapshot.panelMembershipBadgeLeft < snapshot.panelCommunityBadgeLeft, `${snapshot.step}: membership badge leads its community series`);
                assert.ok(snapshot.panelCommunityBadgeTop > snapshot.panelOfficialBadgeTop, `${snapshot.step}: the community series remains below official badges`);
                assert.ok(Math.abs(snapshot.panelCommunityBadgeTop - snapshot.panelOfficialBadgeBottom - 32) < 0.5, `${snapshot.step}: community and official badge rows retain their 32px gap`);
                assert.deepEqual(snapshot.panelOrgIconSize, [24, 24], `${snapshot.step}: organization logo container is 24px`);
                assert.deepEqual(snapshot.panelVerifiedIconSize, [24, 24], `${snapshot.step}: verified icon is 24px`);
                assert.deepEqual(snapshot.panelMembershipIconSize, [24, 24], `${snapshot.step}: membership gem icon is 24px`);
                assert.match(snapshot.panelMembershipIconBackground, /linear-gradient/, `${snapshot.step}: membership gem uses a blue gradient`);
            }
            assert.deepEqual(snapshot.profileAvatarSlotSize, [27, 27], `${snapshot.step}: profile header avatar badge remains unchanged`);
            if (isFeed) {
                assert.deepEqual(snapshot.postAvatarSlotSize, [18, 18], `${snapshot.step}: post avatar badge remains unchanged`);
                assert.deepEqual(snapshot.postOrganizationSize, [16, 16], `${snapshot.step}: post organization logo remains unchanged`);
            }
        }
    } finally {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(temp, { recursive: true, force: true });
    }
});

test('interrupting badge opening reverses from the current frame, including the initial frame', { skip: !browser && 'Chromium is not installed' }, () => {
    const feedScript = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
    const begin = feedScript.indexOf('    function initializeBadgeDetails(panel) {');
    const end = feedScript.indexOf('    function createCommunityAvatarBadgeSlot(', begin);
    assert.ok(begin >= 0 && end > begin, 'expected the actual badge details initializer');
    const initializer = feedScript.slice(begin, end);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-badge-interrupted-opening-'));
    const file = path.join(temp, 'fixture.html');
    const markup = `<!doctype html><html><head>${styleBlocks}</head><body>
      <section class="community-profile-badges-panel has-badges"><div class="community-profile-badges-community-row">
        <span class="community-profile-badge community-profile-badge-membership" data-badge-detail-title="Title" data-badge-detail-description="Description"><span class="community-profile-badge-icon"></span></span>
        <span class="community-profile-badge community-profile-badge-community" data-badge-detail-title="Other" data-badge-detail-description="Other description"><span class="community-profile-badge-icon"></span></span>
      </div></section><button id="outside">Outside</button><pre id="result"></pre>
      <script>
        function translate(value) { return value; }
        function setBadgeDescriptionKeys() {}
        ${initializer}
        const panel = document.querySelector('.community-profile-badges-panel');
        const badge = panel.querySelector('.community-profile-badge-membership');
        const other = panel.querySelector('.community-profile-badge-community');
        initializeBadgeDetails(panel);
        const wait = () => new Promise(resolve => setTimeout(resolve, 0));
        function parts() {
          const detail = panel.querySelector('.community-profile-badge-detail');
          return [badge.getAnimations()[0], ...['background', 'title', 'description'].map(name => detail.querySelector('.community-profile-badge-detail-' + name).getAnimations()[0])];
        }
        function sample(group) {
          const detail = panel.querySelector('.community-profile-badge-detail');
          return { times: group.map(animation => animation.currentTime), rates: group.map(animation => animation.playbackRate),
            iconWidth: badge.querySelector('.community-profile-badge-icon').getBoundingClientRect().width,
            backgroundOpacity: Number(getComputedStyle(detail.querySelector('.community-profile-badge-detail-background')).opacity),
            titleOpacity: Number(getComputedStyle(detail.querySelector('.community-profile-badge-detail-title')).opacity),
            descriptionOpacity: Number(getComputedStyle(detail.querySelector('.community-profile-badge-detail-description')).opacity) };
        }
        async function run() {
          const cases = [];
          for (const times of [[0,0,0,0], [1,1,1,1], [16,16,16,16], [80,80,80,80], [150,150,150,150], [300,300,300,300], [0,80,80,80], [80,0,0,0]]) {
            badge.click();
            const group = parts();
            group.forEach((animation, index) => { animation.pause(); animation.currentTime = times[index]; });
            const before = sample(group);
            document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            const after = sample(group);
            group.forEach(animation => animation.finish());
            await wait();
            cases.push({ times, before, after, closed: !panel.querySelector('.community-profile-badge-detail'), restored: badge.parentElement.classList.contains('community-profile-badges-community-row') });
          }
          badge.click();
          const detail = panel.querySelector('.community-profile-badge-detail');
          document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          badge.click();
          const reopened = badge.getAttribute('aria-expanded') === 'true' && panel.querySelector('.community-profile-badge-detail') === detail;
          await wait();
          const reopenedSurvived = panel.querySelector('.community-profile-badge-detail') === detail;
          panel.communityResetBadgeDetails();
          const reopenCases = [];
          for (const times of [[300,300,300,300], [300,150,300,150], [150,300,150,300]]) {
            badge.click();
            const currentDetail = panel.querySelector('.community-profile-badge-detail');
            const group = parts();
            group.forEach((animation, index) => { animation.pause(); animation.currentTime = times[index]; });
            const before = sample(group);
            document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            badge.click();
            const after = sample(group);
            await wait();
            reopenCases.push({ times, before, after, survived: panel.querySelector('.community-profile-badge-detail') === currentDetail });
            panel.communityResetBadgeDetails();
          }
          badge.click();
          Object.defineProperty(parts()[0], 'currentTime', { configurable: true, get: () => null });
          document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          const invalidCloseSafe = !panel.querySelector('.community-profile-badge-detail');
          badge.click();
          const interruptedGroup = parts();
          interruptedGroup.forEach(animation => { animation.pause(); animation.currentTime = 150; });
          document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          Object.defineProperty(interruptedGroup[0], 'currentTime', { configurable: true, get: () => null });
          badge.click();
          const invalidReopenSafe = !panel.querySelector('.community-profile-badge-detail');
          await wait();
          badge.click();
          other.click();
          await wait();
          const switched = panel.querySelector('.community-profile-badge-detail .community-profile-badge') === other;
          document.getElementById('result').textContent = encodeURIComponent(JSON.stringify({ cases, reopenCases, reopened, reopenedSurvived, invalidCloseSafe, invalidReopenSafe, switched }));
        }
        run().catch(error => { document.getElementById('result').textContent = encodeURIComponent(JSON.stringify({ error: String(error.stack || error) })); });
      </script></body></html>`;
    try {
        fs.writeFileSync(file, markup);
        const result = spawnSync(browser, [
            '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--virtual-time-budget=3000',
            `--user-data-dir=${path.join(temp, 'browser')}`, '--dump-dom', pathToFileURL(file).href
        ], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
        assert.equal(result.status, 0, `Chromium failed: ${result.error || result.stderr}`);
        const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
        assert.ok(match, `browser did not return results: ${result.stderr}`);
        const data = JSON.parse(decodeURIComponent(match[1]));
        assert.equal(data.error, undefined, data.error);
        for (const item of data.cases) {
            assert.equal(item.closed, true, `card should close at ${item.times}`);
            assert.equal(item.restored, true, `badge should return at ${item.times}`);
            for (const [index, time] of item.before.times.entries()) {
                assert.ok(Math.abs(item.after.times[index] - time) < .1, `animation ${index} must not jump on interruption: ${JSON.stringify(item)}`);
            }
            assert.deepEqual(item.after.rates, [-1.2, -1.2, -1.2, -1.2], `closing direction must apply immediately: ${JSON.stringify(item)}`);
            for (const property of ['iconWidth', 'backgroundOpacity', 'titleOpacity', 'descriptionOpacity']) {
                assert.ok(Math.abs(item.after[property] - item.before[property]) < .1, `${property} must not jump on interruption: ${JSON.stringify(item)}`);
            }
        }
        for (const item of data.reopenCases) {
            assert.equal(item.survived, true, 'reopened card must survive the old closing callback');
            assert.deepEqual(item.after.rates, [1, 1, 1, 1], 'reopening resumes at the original speed');
            for (const [index, time] of item.before.times.entries()) {
                assert.ok(Math.abs(item.after.times[index] - time) < .1, `animation ${index} must not rewind when reopening: ${JSON.stringify(item)}`);
            }
            for (const property of ['iconWidth', 'backgroundOpacity', 'titleOpacity', 'descriptionOpacity']) {
                assert.ok(Math.abs(item.after[property] - item.before[property]) < .1, `${property} must not jump when reopening: ${JSON.stringify(item)}`);
            }
        }
        assert.equal(data.reopened, true, 'immediate reopen should resume the same card');
        assert.equal(data.reopenedSurvived, true, 'an old closing callback must not remove the reopened card');
        assert.equal(data.invalidCloseSafe, true, 'an inactive animation should close safely');
        assert.equal(data.invalidReopenSafe, true, 'an inactive animation should not leave a reopened card stuck');
        assert.equal(data.switched, true, 'immediate switch must still open the new badge');
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
});

test('badge details respect reduced-motion preferences in a real browser', { skip: !browser && 'Chromium is not installed' }, () => {
    const feedScript = fs.readFileSync(path.join(root, 'script/community-home-feed-footer.js'), 'utf8');
    const begin = feedScript.indexOf('    function initializeBadgeDetails(panel) {');
    const end = feedScript.indexOf('    function createCommunityAvatarBadgeSlot(', begin);
    assert.ok(begin >= 0 && end > begin, 'expected the actual badge details initializer');
    const initializer = feedScript.slice(begin, end);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-badge-reduced-motion-'));
    const file = path.join(temp, 'fixture.html');
    const markup = `<!doctype html><html><head>${styleBlocks}</head><body>
      <section class="community-profile-badges-panel has-badges">
        <span class="community-profile-badge community-profile-badge-membership" data-badge-detail-title="Title" data-badge-detail-description="Description"><span class="community-profile-badge-icon"></span></span>
      </section><button id="outside">Outside</button><pre id="result"></pre>
      <script>
        function translate(value) { return value; }
        function setBadgeDescriptionKeys() {}
        ${initializer}
        const panel = document.querySelector('.community-profile-badges-panel');
        const badge = panel.querySelector('.community-profile-badge');
        initializeBadgeDetails(panel);
        badge.click();
        const detail = panel.querySelector('.community-profile-badge-detail');
        const background = detail.querySelector('.community-profile-badge-detail-background');
        const title = detail.querySelector('.community-profile-badge-detail-title');
        const description = detail.querySelector('.community-profile-badge-detail-description');
        const data = { prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
          open: badge.getAttribute('aria-expanded'), badgeAnimations: badge.getAnimations().length,
          backgroundAnimation: getComputedStyle(background).animationName, titleAnimation: getComputedStyle(title).animationName,
          descriptionAnimation: getComputedStyle(description).animationName, titleClip: getComputedStyle(title).clipPath,
          descriptionClip: getComputedStyle(description).clipPath, iconWidth: badge.querySelector('.community-profile-badge-icon').getBoundingClientRect().width };
        badge.click();
        data.closed = !panel.querySelector('.community-profile-badge-detail') && badge.getAttribute('aria-expanded') === 'false';
        badge.click();
        document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        data.outsidePointerClosed = !panel.querySelector('.community-profile-badge-detail') && badge.getAttribute('aria-expanded') === 'false';
        badge.click();
        badge.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.getElementById('outside') }));
        data.outsideFocusClosed = !panel.querySelector('.community-profile-badge-detail') && badge.getAttribute('aria-expanded') === 'false';
        document.getElementById('result').textContent = encodeURIComponent(JSON.stringify(data));
      </script></body></html>`;
    try {
        fs.writeFileSync(file, markup);
        const result = spawnSync(browser, [
            '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--force-prefers-reduced-motion',
            `--user-data-dir=${path.join(temp, 'browser')}`, '--dump-dom', pathToFileURL(file).href
        ], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
        assert.equal(result.status, 0, `Chromium failed: ${result.error || result.stderr}`);
        const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
        assert.ok(match, `browser did not return results: ${result.stderr}`);
        assert.deepEqual(JSON.parse(decodeURIComponent(match[1])), {
            prefersReducedMotion: true, open: 'true', badgeAnimations: 0, backgroundAnimation: 'none',
            titleAnimation: 'none', descriptionAnimation: 'none', titleClip: 'none', descriptionClip: 'none', iconWidth: 42, closed: true,
            outsidePointerClosed: true, outsideFocusClosed: true
        });
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
});
