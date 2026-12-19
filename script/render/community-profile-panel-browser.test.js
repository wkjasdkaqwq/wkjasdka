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
        window.fetch = async function(input) {
          const url = new URL(input, location.origin);
          const post = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'wkjasdkaqwq', author: 'cwkjasdka', content: 'A profile update', createdAt: '2026-12-01T12:00:00Z', likeCount: 0, dislikeCount: 0, commentCount: 0, viewCount: 0 };
          const data = url.pathname.includes('/posts/profile/')
            ? { success: true, username: 'wkjasdkaqwq', nickname: 'cwkjasdka', description: '', avatarUrl: null }
            : { success: true, posts: [post], viewer: { username: 'viewer' }, nextCursor: null };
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
            snapshot('initial-feed');
            click('badge'); snapshot('badge');
            const membershipBadge = badge.querySelector('.community-profile-badge-membership');
            const membershipBadgeParent = membershipBadge.parentElement;
            const membershipOriginalRect = membershipBadge.getBoundingClientRect();
            const communityBadge = badge.querySelector('.community-profile-badge-community');
            const communityBadgeOriginalRect = communityBadge.getBoundingClientRect();
            membershipBadge.click();
            const openingDetail = badge.querySelector('.community-profile-badge-detail');
            const openingIcon = membershipBadge.querySelector('.community-profile-badge-icon');
            const openingProgress = { iconWidths: [], cardClipPaths: [], iconAnimationNames: [], reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches };
            function sampleOpeningProgress() {
              openingProgress.iconWidths.push(parseFloat(getComputedStyle(openingIcon).width));
              openingProgress.cardClipPaths.push(getComputedStyle(openingDetail).clipPath);
              openingProgress.iconAnimationNames.push(getComputedStyle(openingIcon).animationName);
            }
            const iconAnimation = openingIcon.getAnimations().find(animation => animation.animationName === 'community-profile-badge-icon-in');
            const cardAnimation = openingDetail.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-in');
            if (!iconAnimation || !cardAnimation) throw new Error('the badge icon and detail card should start their animations together');
            iconAnimation.pause();
            cardAnimation.pause();
            for (const currentTime of [0, 80, 160]) {
              iconAnimation.currentTime = currentTime;
              cardAnimation.currentTime = currentTime;
              sampleOpeningProgress();
            }
            iconAnimation.play();
            cardAnimation.play();
            details.push({ kind: 'single-transition-start', active: membershipBadge.classList.contains('is-detail-active'), cardPresent: Boolean(openingDetail), cardAnimation: openingDetail ? getComputedStyle(openingDetail).animationName : null, badgeTransform: getComputedStyle(membershipBadge).transform, ...openingProgress });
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
              animationName: getComputedStyle(detail).animationName });
            membershipBadge.click();
            details.push({ kind: 'membership-close', closed: !badge.querySelector('.community-profile-badge-detail'), restored: membershipBadge.parentElement === membershipBadgeParent, badgeExpanded: membershipBadge.getAttribute('aria-expanded') });
            const verifiedBadge = badge.querySelector('.community-profile-badge-official');
            verifiedBadge.click();
            await waitForDetail();
            detail = badge.querySelector('.community-profile-badge-detail');
            details.push({ kind: 'verified', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent });
            verifiedBadge.click();
            const organizationBadge = badge.querySelector('.community-profile-badge-organization');
            organizationBadge.click();
            detail = badge.querySelector('.community-profile-badge-detail');
            const organizationIcon = detail?.querySelector('.community-profile-badge-detail-art .community-profile-badge-organization-icon');
            const organizationAnimation = organizationIcon?.getAnimations().find(animation => animation.animationName === 'community-profile-badge-organization-icon-in');
            const organizationCardAnimation = detail?.getAnimations().find(animation => animation.animationName === 'community-profile-badge-detail-in');
            if (!organizationAnimation || !organizationCardAnimation) throw new Error('the organization icon and detail card should animate together');
            organizationAnimation.pause();
            organizationCardAnimation.pause();
            const organizationIconWidths = [];
            for (const currentTime of [0, 80, 160]) {
              organizationAnimation.currentTime = currentTime;
              organizationCardAnimation.currentTime = currentTime;
              organizationIconWidths.push(organizationIcon.getBoundingClientRect().width);
            }
            organizationAnimation.currentTime = 300;
            organizationCardAnimation.currentTime = 300;
            details.push({ kind: 'organization', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent,
              iconSize: (() => { const rect = organizationIcon?.getBoundingClientRect(); return rect ? [rect.width, rect.height] : null; })(), iconWidths: organizationIconWidths });
            organizationBadge.click();
            const careBadge = badge.querySelector('.community-profile-badge-community');
            careBadge.click();
            await waitForDetail();
            detail = badge.querySelector('.community-profile-badge-detail');
            details.push({ kind: 'care', title: detail?.querySelector('.community-profile-badge-detail-title')?.textContent,
              description: detail?.querySelector('.community-profile-badge-detail-description')?.textContent });
            careBadge.click();
            const keyboardBadge = badge.querySelector('.community-profile-badge-membership');
            keyboardBadge.focus();
            keyboardBadge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            const keyboardOpened = Boolean(badge.querySelector('.community-profile-badge-detail'));
            keyboardBadge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            details.push({ kind: 'keyboard-open-close', opened: keyboardOpened, closed: !badge.querySelector('.community-profile-badge-detail'), restored: keyboardBadge.parentElement === membershipBadgeParent, badgeExpanded: keyboardBadge.getAttribute('aria-expanded') });
            click('description'); snapshot('description');
            click('feed'); snapshot('feed-again');
            document.documentElement.classList.add('dark-mode');
            snapshot('dark-feed');
            click('badge'); snapshot('dark-badge');
            click('feed'); snapshot('dark-feed-again');
            result.textContent = encodeURIComponent(JSON.stringify({ snapshots, details }));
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
        const { iconWidths, cardClipPaths, iconAnimationNames, reducedMotion, ...openingDetails } = data.details[0];
        assert.deepEqual(openingDetails, { kind: 'single-transition-start', active: true, cardPresent: true, cardAnimation: 'community-profile-badge-detail-in', badgeTransform: 'none' });
        assert.ok(iconWidths[0] < iconWidths[1] && iconWidths[1] < iconWidths[2] && iconWidths[2] <= 42, `badge icon should grow continuously during card reveal: ${iconWidths}; animations=${data.details[0].iconAnimationNames}; reducedMotion=${data.details[0].reducedMotion}`);
        assert.ok(cardClipPaths[0] !== cardClipPaths[1] && cardClipPaths[1] !== cardClipPaths[2], `card reveal should progress continuously with the icon: ${cardClipPaths}`);
        assert.deepEqual(iconAnimationNames, ['community-profile-badge-icon-in', 'community-profile-badge-icon-in', 'community-profile-badge-icon-in']);
        assert.equal(reducedMotion, false, 'the regular-motion Chromium fixture should exercise the animation keyframes');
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
        assert.deepEqual(data.details[2], { kind: 'membership-close', closed: true, restored: true, badgeExpanded: 'false' });
        assert.equal(data.details[3].kind, 'verified');
        assert.equal(data.details[3].title, 'Echo Verified');
        assert.equal(data.details[3].description, 'This account has been officially verified by Echo.');
        const { iconWidths: organizationIconWidths, ...organizationDetails } = data.details[4];
        assert.deepEqual(organizationDetails, { kind: 'organization', title: 'Echo Organization', description: 'This badge identifies this account as part of the Echo organization.', iconSize: [42, 42] });
        assert.ok(organizationIconWidths[0] < organizationIconWidths[1] && organizationIconWidths[1] < organizationIconWidths[2] && organizationIconWidths[2] < 42, `organization icon should grow continuously with its card: ${organizationIconWidths}`);
        assert.deepEqual(data.details[5], { kind: 'care', title: 'Community Care', description: 'Awarded for showing care and support within the community.' });
        assert.deepEqual(data.details[6], { kind: 'keyboard-open-close', opened: true, closed: true, restored: true, badgeExpanded: 'false' });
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
