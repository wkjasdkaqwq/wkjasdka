(function () {
    'use strict';

    function setProfileDescription(element, value) {
        if (!element) return;
        const description = typeof value === 'string' ? value.trim() : '';
        if (description) {
            element.removeAttribute('data-i18n');
            element.textContent = description;
        } else {
            element.setAttribute('data-i18n', 'communityProfileNoDescription');
            element.textContent = translate('communityProfileNoDescription');
        }
        element.hidden = false;
    }

    function renderProfilePersonalInfo(layout) {
        if (!layout) return;
        const birthDateElement = layout.querySelector('[data-profile-info="birthDate"]');
        const genderElement = layout.querySelector('[data-profile-info="gender"]');
        const birthDate = birthDateElement && birthDateElement.dataset.profileValue;
        const gender = genderElement && genderElement.dataset.profileValue;
        if (birthDateElement) {
            const match = typeof birthDate === 'string' && birthDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            const date = match ? new Date(`${birthDate}T00:00:00Z`) : null;
            if (date && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === birthDate) {
                birthDateElement.removeAttribute('data-i18n');
                const snapshot = window.communityDisplayFormatSnapshot;
                birthDateElement.textContent = snapshot && window.CommunityDisplayFormat
                    ? window.CommunityDisplayFormat.formatDate(date, document.documentElement.lang || 'en-GB', snapshot, 'UTC')
                    : date.toLocaleDateString(document.documentElement.lang || 'en-GB', {
                        year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
                    });
            } else {
                birthDateElement.setAttribute('data-i18n', 'communityProfileNotProvided');
                birthDateElement.textContent = translate('communityProfileNotProvided');
            }
        }
        if (genderElement) {
            const genderKeys = {
                male: 'communityProfileGenderMale',
                female: 'communityProfileGenderFemale',
                'prefer-not-to-say': 'communityProfileGenderPreferNotToSay'
            };
            const key = Object.prototype.hasOwnProperty.call(genderKeys, gender)
                ? genderKeys[gender]
                : 'communityProfileNotProvided';
            genderElement.setAttribute('data-i18n', key);
            genderElement.textContent = translate(key);
        }
    }

    function setProfilePersonalInfo(layout, profile) {
        if (!layout) return;
        const info = profile && typeof profile === 'object' ? profile : {};
        const birthDateElement = layout.querySelector('[data-profile-info="birthDate"]');
        const genderElement = layout.querySelector('[data-profile-info="gender"]');
        if (birthDateElement) birthDateElement.dataset.profileValue = typeof info.birthDate === 'string' ? info.birthDate : '';
        if (genderElement) genderElement.dataset.profileValue = typeof info.gender === 'string' ? info.gender : '';
        renderProfilePersonalInfo(layout);
    }

    function hasEchoOrganizationBadge(username) {
        return typeof username === 'string'
            && username.trim().replace(/^@+/, '').normalize('NFKC').toLocaleLowerCase() === 'wkjasdkaqwq';
    }

    function hasCommunityMembershipBadge(username) {
        return typeof username === 'string'
            && username.trim().replace(/^@+/, '').normalize('NFKC').toLocaleLowerCase() === 'wkjasdkaqwq';
    }

    function hasOfficialEmployeeBadge(username) {
        if (typeof username !== 'string') return false;
        const normalizedUsername = username.trim().replace(/^@+/, '').normalize('NFKC').toLocaleLowerCase();
        return ['h', 'channgal'].includes(normalizedUsername);
    }

    function setBadgeDescriptionKeys(badge, titleKey, descriptionKey) {
        badge.dataset.badgeDetailTitle = titleKey;
        badge.dataset.badgeDetailDescription = descriptionKey;
        return badge;
    }

    function createOfficialVerificationBadge(extraClass = '') {
        const badge = document.createElement('span');
        badge.className = `community-profile-badge community-profile-badge-official${extraClass ? ` ${extraClass}` : ''}`;
        setBadgeDescriptionKeys(badge, 'communityProfileBadgeDetailVerifiedTitle', 'communityProfileBadgeDetailVerifiedDescription');
        badge.dataset.badgeCategory = 'official';
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', translate('communityProfileBadgeOfficialVerified'));
        badge.title = translate('communityProfileBadgeOfficialVerified');
        const icon = document.createElement('span');
        icon.className = 'community-profile-badge-icon';
        icon.setAttribute('aria-hidden', 'true');
        const iconMask = 'url("/resource/icon/bootstrap-icons/patch-check-fill.svg")';
        icon.style.maskImage = iconMask;
        icon.style.webkitMaskImage = iconMask;
        badge.append(icon);
        return badge;
    }

    function createOfficialEmployeeBadge(extraClass = '') {
        const badge = document.createElement('span');
        badge.className = `community-profile-badge community-profile-badge-employee${extraClass ? ` ${extraClass}` : ''}`;
        setBadgeDescriptionKeys(badge, 'communityProfileBadgeDetailEmployeeTitle', 'communityProfileBadgeDetailEmployeeDescription');
        badge.dataset.badgeCategory = 'official';
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', translate('communityProfileBadgeOfficialEmployee'));
        badge.title = translate('communityProfileBadgeOfficialEmployee');
        const icon = document.createElement('span');
        icon.className = 'community-profile-badge-icon community-profile-badge-employee-icon';
        icon.setAttribute('aria-hidden', 'true');
        const iconMask = 'url("/resource/icon/bootstrap-icons/wrench-adjustable.svg")';
        icon.style.maskImage = iconMask;
        icon.style.webkitMaskImage = iconMask;
        badge.append(icon);
        return badge;
    }

    function createCommunityCareBadge(extraClass = '') {
        const badge = document.createElement('span');
        badge.className = `community-profile-badge community-profile-badge-community${extraClass ? ` ${extraClass}` : ''}`;
        setBadgeDescriptionKeys(badge, 'communityProfileBadgeDetailCareTitle', 'communityProfileBadgeDetailCareDescription');
        badge.dataset.badgeCategory = 'community';
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', translate('communityProfileBadgeCommunityCare'));
        badge.title = translate('communityProfileBadgeCommunityCare');
        const icon = document.createElement('span');
        icon.className = 'community-profile-badge-icon community-profile-badge-community-icon';
        icon.setAttribute('aria-hidden', 'true');
        const iconMask = 'url("/resource/icon/fontawesome/hand-holding-heart.svg")';
        icon.style.maskImage = iconMask;
        icon.style.webkitMaskImage = iconMask;
        badge.append(icon);
        return badge;
    }

    function markSponsorAwardBadge(badge) {
        badge.dataset.sponsorAward = 'true';
        return badge;
    }

    function createCommunityMembershipBadge(extraClass = '') {
        const badge = document.createElement('span');
        badge.className = `community-profile-badge community-profile-badge-membership${extraClass ? ` ${extraClass}` : ''}`;
        setBadgeDescriptionKeys(badge, 'communityProfileBadgeDetailMembershipTitle', 'communityProfileBadgeDetailMembershipDescription');
        badge.dataset.badgeCategory = 'community';
        badge.setAttribute('role', 'img');
        badge.setAttribute('aria-label', translate('communityProfileBadgeMembership'));
        badge.title = translate('communityProfileBadgeMembership');
        const icon = document.createElement('span');
        icon.className = 'community-profile-badge-icon community-profile-badge-membership-icon';
        icon.setAttribute('aria-hidden', 'true');
        const iconMask = 'url("/resource/icon/bootstrap-icons/gem.svg")';
        icon.style.maskImage = iconMask;
        icon.style.webkitMaskImage = iconMask;
        badge.append(icon);
        return badge;
    }

    function createEchoOrganizationBadge(extraClass = '') {
        const container = document.createElement('span');
        container.className = `community-profile-organization-logo-container${extraClass ? ` ${extraClass}` : ''}`;
        container.dataset.organizationBadge = 'echo';
        const logo = document.createElement('img');
        logo.className = 'community-profile-organization-logo';
        logo.setAttribute('src', '/resource/echo%20logo.png');
        logo.setAttribute('alt', 'Echo organization logo');
        container.append(logo);
        return container;
    }

    function initializeBadgeDetails(panel) {
        if (!panel) return;
        for (const badge of panel.querySelectorAll('.community-profile-badge')) {
            badge.setAttribute('role', 'button');
            badge.setAttribute('tabindex', '0');
            badge.setAttribute('aria-expanded', 'false');
            if (badge.classList.contains('community-profile-badge-organization')) {
                setBadgeDescriptionKeys(badge, 'communityProfileBadgeDetailOrganizationTitle', 'communityProfileBadgeDetailOrganizationDescription');
                badge.setAttribute('aria-label', translate('communityProfileBadgeDetailOrganizationTitle'));
                badge.title = translate('communityProfileBadgeDetailOrganizationTitle');
            }
        }
        let badgeOpeningAnimation = null;
        let detailState = null;
        let pendingBadge = null;
        let closingVersion = 0;
        let internalPointer = false;
        let internalPointerTimer = 0;
        const suppressInternalPointerBlur = () => {
            internalPointer = true;
            window.clearTimeout(internalPointerTimer);
            internalPointerTimer = window.setTimeout(() => { internalPointer = false; internalPointerTimer = 0; }, 0);
        };
        const stopDismissListeners = () => {
            document.removeEventListener('pointerdown', dismissOnOutsidePointer, true);
            document.removeEventListener('focusin', dismissOnOutsideFocus, true);
            window.clearTimeout(internalPointerTimer);
            internalPointerTimer = 0;
            internalPointer = false;
        };
        const dismissOnOutsidePointer = event => {
            const state = detailState;
            if (!state) return;
            if (!panel.isConnected) {
                stopDismissListeners();
                return;
            }
            if (state.detail.contains(event.target)) {
                suppressInternalPointerBlur();
                return;
            }
            internalPointer = false;
            closeDetails();
        };
        const dismissOnOutsideFocus = event => {
            const state = detailState;
            if (!state || internalPointer || state.detail.contains(event.target)) return;
            if (state.closing) {
                if (pendingBadge && !pendingBadge.contains(event.target)) pendingBadge = null;
            } else closeDetails();
        };
        const restoreDetails = state => {
            const { badge: activeBadge, detail, placeholder } = state;
            const hadFocus = activeBadge && document.activeElement === activeBadge;
            stopDismissListeners();
            badgeOpeningAnimation?.cancel();
            badgeOpeningAnimation = null;
            if (activeBadge) {
                if (placeholder?.parentElement) placeholder.replaceWith(activeBadge);
                activeBadge.classList.remove('is-detail-active', 'community-profile-badge-detail-art');
                activeBadge.setAttribute('aria-expanded', 'false');
                if (hadFocus) activeBadge.focus({ preventScroll: true });
            }
            detail?.remove();
            placeholder?.remove();
            panel.classList.remove('has-open-badge-detail');
            panel.querySelectorAll('.has-open-badge-detail').forEach(element => element.classList.remove('has-open-badge-detail'));
            detailState = null;
        };
        const playBadgeAnimationFromCurrentFrame = (animation, rate) => {
            if (!Number.isFinite(animation.currentTime)) throw new Error('Badge animation has no active time');
            const time = Math.max(0, animation.currentTime);
            const end = animation.effect?.getComputedTiming?.().endTime;
            // Freeze the displayed frame before changing direction; playing at an endpoint can auto-rewind.
            animation.pause();
            animation.currentTime = time;
            animation.playbackRate = rate;
            if ((rate < 0 && time === 0) || (rate > 0 && Number.isFinite(end) && time >= end)) animation.finish();
            else animation.play();
        };
        const closeDetails = (nextBadge = null) => {
            pendingBadge = nextBadge;
            const state = detailState;
            if (!state || state.closing) return;
            state.closing = true;
            state.badge.setAttribute('aria-expanded', 'false');
            const finishClosing = () => {
                if (detailState !== state || !state.closing || version !== closingVersion) return;
                const next = pendingBadge;
                pendingBadge = null;
                restoreDetails(state);
                if (next && panel.isConnected && !panel.hidden && panel.contains(next)) openDetails(next);
            };
            const version = ++closingVersion;
            const parts = [state.detail.querySelector('.community-profile-badge-detail-background'),
                state.detail.querySelector('.community-profile-badge-detail-title'),
                state.detail.querySelector('.community-profile-badge-detail-description')];
            const animations = [badgeOpeningAnimation, ...parts.map(part => part?.getAnimations?.()[0])];
            if (animations.some(animation => !animation || typeof animation.pause !== 'function'
                || typeof animation.play !== 'function' || typeof animation.finish !== 'function')) {
                finishClosing();
                return;
            }
            state.animations = animations;
            try {
                animations.forEach(animation => playBadgeAnimationFromCurrentFrame(animation, -1.2));
                Promise.all(animations.map(animation => animation.finished)).then(finishClosing, finishClosing);
            } catch (_) {
                finishClosing();
            }
        };
        const openDetails = badge => {
            if (detailState?.badge === badge) {
                if (!detailState.closing) {
                    closeDetails();
                } else {
                    pendingBadge = null;
                    detailState.closing = false;
                    closingVersion++;
                    badge.setAttribute('aria-expanded', 'true');
                    try {
                        detailState.animations.forEach(animation => playBadgeAnimationFromCurrentFrame(animation, 1));
                    } catch (_) {
                        restoreDetails(detailState);
                    }
                }
                return;
            }
            if (detailState) {
                closeDetails(badge);
                return;
            }
            const parent = badge.parentElement;
            if (!parent) return;
            const badgeRect = badge.getBoundingClientRect();
            const icon = badge.querySelector('.community-profile-badge-icon, .community-profile-badge-organization-icon') || badge;
            const originalIconRect = icon.getBoundingClientRect();
            const hadFocus = document.activeElement === badge;
            const parentRect = parent.getBoundingClientRect();
            // Anchor the card to the badge's layout position, not its in-progress press translation.
            const pressTranslate = window.getComputedStyle(badge).translate;
            const [pressX = 0, pressY = 0] = pressTranslate && pressTranslate !== 'none'
                ? pressTranslate.split(/\s+/).map(value => Number.parseFloat(value) || 0) : [];
            const scale = 1.35;
            const enlargedLeft = badgeRect.left - pressX - (badgeRect.width * (scale - 1)) / 2;
            const enlargedTop = badgeRect.top - pressY - (badgeRect.height * (scale - 1)) / 2;
            const left = enlargedLeft - parentRect.left - parent.clientLeft;
            const top = enlargedTop - parentRect.top - parent.clientTop;
            const parentStyle = window.getComputedStyle(parent);
            const rightPadding = Number.parseFloat(parentStyle.paddingRight) || 0;
            const availableWidth = Math.max(0, Math.min(parent.clientWidth, parent.clientWidth - left - rightPadding));
            const placeholder = document.createElement('span');
            placeholder.className = 'community-profile-badge-detail-placeholder';
            placeholder.setAttribute('aria-hidden', 'true');
            placeholder.style.flex = `0 0 ${badgeRect.width}px`;
            placeholder.style.width = `${badgeRect.width}px`;
            placeholder.style.height = `${badgeRect.height}px`;
            parent.classList.add('has-open-badge-detail');
            parent.insertBefore(placeholder, badge);
            const detail = document.createElement('section');
            detail.className = 'community-profile-badge-detail';
            detail.setAttribute('role', 'region');
            detail.setAttribute('aria-live', 'polite');
            detail.style.width = `${availableWidth}px`;
            detail.style.left = `${left}px`;
            detail.style.top = `${top}px`;
            const background = document.createElement('span');
            background.className = 'community-profile-badge-detail-background';
            background.setAttribute('aria-hidden', 'true');
            const heading = document.createElement('div');
            heading.className = 'community-profile-badge-detail-heading';
            const title = document.createElement('h3');
            title.className = 'community-profile-badge-detail-title';
            title.dataset.i18n = badge.dataset.badgeDetailTitle;
            title.textContent = translate(badge.dataset.badgeDetailTitle);
            parent.append(detail);
            heading.append(badge, title);
            badge.classList.add('is-detail-active', 'community-profile-badge-detail-art');
            badge.setAttribute('aria-expanded', 'true');
            const description = document.createElement('p');
            description.className = 'community-profile-badge-detail-description';
            description.dataset.i18n = badge.dataset.badgeDetailDescription;
            description.textContent = translate(badge.dataset.badgeDetailDescription);
            detail.append(background, heading, description);
            // Match the text clipping edge to the expanding card background, without clipping the badge.
            const backgroundRect = background.getBoundingClientRect();
            for (const copy of [title, description]) {
                const copyRect = copy.getBoundingClientRect();
                copy.style.setProperty('--badge-copy-start-right', `${copyRect.right - backgroundRect.left - 64}px`);
                copy.style.setProperty('--badge-copy-start-bottom', `${copyRect.bottom - backgroundRect.top - 64}px`);
                copy.style.setProperty('--badge-copy-end-right', `${copyRect.right - backgroundRect.right}px`);
                copy.style.setProperty('--badge-copy-end-bottom', `${copyRect.bottom - backgroundRect.bottom}px`);
            }
            if (hadFocus) badge.focus({ preventScroll: true });
            const finalIconRect = icon.getBoundingClientRect();
            const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            if (!reduceMotion && typeof badge.animate === 'function' && finalIconRect.width && finalIconRect.height) {
                // Invert the DOM move before the first paint, then animate from the original icon's position and size.
                const x = originalIconRect.left + originalIconRect.width / 2 - finalIconRect.left - finalIconRect.width / 2;
                const y = originalIconRect.top + originalIconRect.height / 2 - finalIconRect.top - finalIconRect.height / 2;
                const scaleX = originalIconRect.width / finalIconRect.width;
                const scaleY = originalIconRect.height / finalIconRect.height;
                badgeOpeningAnimation = badge.animate([
                    { transform: `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})` },
                    { transform: 'translate(0, 0) scale(1)' }
                ], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' });
            }
            detailState = { badge, detail, placeholder, closing: false, animations: null };
            document.addEventListener('pointerdown', dismissOnOutsidePointer, true);
            document.addEventListener('focusin', dismissOnOutsideFocus, true);
        };
        panel.communityResetBadgeDetails = () => {
            pendingBadge = null;
            closingVersion++;
            if (detailState) restoreDetails(detailState);
        };
        panel.addEventListener('mousedown', event => {
            // Touch taps can dispatch their compatibility mousedown in a later task.
            if (detailState?.detail.contains(event.target)) suppressInternalPointerBlur();
        }, true);
        panel.addEventListener('click', event => {
            const target = event.target;
            const badge = target instanceof Element ? target.closest('.community-profile-badge[tabindex="0"]') : null;
            if (badge && panel.contains(badge)) openDetails(badge);
        });
        panel.addEventListener('keydown', event => {
            const target = event.target;
            const badge = target instanceof Element ? target.closest('.community-profile-badge[tabindex="0"]') : null;
            if (badge && panel.contains(badge) && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                openDetails(badge);
                return;
            }
            if (event.key === 'Escape') closeDetails();
        });
        panel.addEventListener('focusout', event => {
            const state = detailState;
            if (!state || internalPointer || !state.detail.contains(event.target)) return;
            if (event.relatedTarget && state.detail.contains(event.relatedTarget)) return;
            if (state.closing) {
                if (pendingBadge && (!event.relatedTarget || !pendingBadge.contains(event.relatedTarget))) pendingBadge = null;
            } else closeDetails();
        });
    }

    function createCommunityAvatarBadgeSlot(username) {
        if (!hasEchoOrganizationBadge(username)) return null;
        const slot = document.createElement('span');
        slot.className = 'community-home-avatar-badge-slot';
        slot.dataset.badgeCategory = 'official';
        slot.setAttribute('aria-hidden', 'true');
        slot.append(createOfficialVerificationBadge());
        return slot;
    }

    function appendNicknameBadges(parent, username, { profileIdentity = false, hasSponsorBadge = false } = {}) {
        if (!parent) return;
        parent.classList.toggle('has-membership-nickname', hasCommunityMembershipBadge(username));
        const badges = [];
        if (hasEchoOrganizationBadge(username)) {
            badges.push(createEchoOrganizationBadge(profileIdentity ? '' : 'community-inline-organization-badge'));
        }
        if (hasOfficialEmployeeBadge(username)) {
            badges.push(createOfficialEmployeeBadge(profileIdentity ? 'community-profile-badge-employee-name' : 'community-inline-employee-badge'));
        }
        if (hasCommunityMembershipBadge(username)) {
            badges.push(createCommunityMembershipBadge(profileIdentity ? 'community-profile-badge-membership-name' : 'community-inline-membership-badge'));
        }
        if (hasSponsorBadge) {
            badges.push(markSponsorAwardBadge(createCommunityCareBadge(profileIdentity ? 'community-profile-badge-community-name' : 'community-inline-community-badge')));
        }
        parent.append(...badges.slice(0, 2));
    }

    function profileTagFromLocation() {
        const requestedTag = new URL(window.location.href).searchParams.get('tag');
        return ['feed', 'badge', 'description'].includes(requestedTag) ? requestedTag : 'feed';
    }

    function createProfileLayout(username, profile, sourceAvatar) {
        const cachedProfile = profile && typeof profile === 'object' ? profile : {};
        const canonicalUsername = typeof cachedProfile.handle === 'string' && cachedProfile.handle.trim()
            ? cachedProfile.handle.trim()
            : username;
        const hasEchoBadge = hasEchoOrganizationBadge(canonicalUsername);
        const hasMembershipBadge = hasCommunityMembershipBadge(canonicalUsername);
        const hasEmployeeBadge = hasOfficialEmployeeBadge(canonicalUsername);
        const layout = document.createElement('div');
        layout.className = 'community-profile-layout';
        const cover = document.createElement('div');
        cover.className = 'community-profile-cover';
        const coverEditControl = document.createElement('div');
        coverEditControl.className = 'community-profile-cover-edit-control';
        const coverEditButton = document.createElement('button');
        coverEditButton.type = 'button';
        coverEditButton.className = 'community-profile-cover-edit-button';
        coverEditButton.setAttribute('aria-label', 'Edit profile cover');
        coverEditButton.setAttribute('aria-expanded', 'false');
        coverEditButton.disabled = true;
        const coverEditIcon = document.createElement('img');
        coverEditIcon.className = 'community-profile-cover-edit-icon';
        coverEditIcon.src = '/resource/icon/bootstrap-icons/pencil.svg';
        coverEditIcon.alt = '';
        coverEditIcon.setAttribute('aria-hidden', 'true');
        coverEditIcon.draggable = false;
        coverEditButton.append(coverEditIcon);
        const coverSaveButton = document.createElement('button');
        coverSaveButton.type = 'button';
        coverSaveButton.className = 'community-profile-cover-save-button';
        coverSaveButton.setAttribute('aria-label', 'Confirm profile cover editing');
        coverSaveButton.disabled = true;
        coverSaveButton.hidden = true;
        const coverSaveIcon = document.createElement('img');
        coverSaveIcon.className = 'community-profile-cover-save-icon';
        coverSaveIcon.src = '/resource/icon/bootstrap-icons/check2.svg';
        coverSaveIcon.alt = '';
        coverSaveIcon.setAttribute('aria-hidden', 'true');
        coverSaveIcon.draggable = false;
        coverSaveButton.append(coverSaveIcon);
        const setCoverEditing = editing => {
            coverEditControl.classList.toggle('is-editing', editing);
            coverEditButton.setAttribute('aria-expanded', String(editing));
            coverEditButton.setAttribute('aria-label', editing ? 'Cancel profile cover editing' : 'Edit profile cover');
            coverEditIcon.src = editing
                ? '/resource/icon/bootstrap-icons/x.svg'
                : '/resource/icon/bootstrap-icons/pencil.svg';
            coverSaveButton.hidden = !editing;
        };
        coverEditButton.addEventListener('click', () => setCoverEditing(!coverEditControl.classList.contains('is-editing')));
        coverSaveButton.addEventListener('click', () => setCoverEditing(false));
        coverEditControl.append(coverSaveButton, coverEditButton);
        cover.append(coverEditControl);
        const avatarRow = document.createElement('div');
        avatarRow.className = 'community-profile-avatar-row';
        const avatarButton = document.createElement('button');
        avatarButton.type = 'button';
        avatarButton.className = 'community-profile-avatar-trigger';
        avatarButton.setAttribute('aria-label', 'Preview profile avatar');
        avatarButton.setAttribute('aria-haspopup', 'dialog');
        avatarButton.setAttribute('aria-controls', 'communityAvatarPreviewDialog');
        const avatar = document.createElement('div');
        avatar.className = 'community-home-avatar community-profile-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        const existingImage = sourceAvatar && sourceAvatar.querySelector('img');
        if (existingImage) {
            borrowedProfileAvatar = { sourceAvatar, image: existingImage, request: sourceAvatar.communityAvatarRequest };
            avatar.replaceChildren(existingImage);
        } else {
            setAvatar(avatar, canonicalUsername, cachedProfile.avatarUrl);
            if (sourceAvatar && sourceAvatar.textContent.trim()) avatar.textContent = sourceAvatar.textContent;
        }
        avatarButton.append(avatar);
        const avatarBadgeSlot = document.createElement('span');
        avatarBadgeSlot.className = 'community-profile-avatar-badge-slot';
        avatarBadgeSlot.dataset.profileBadgeSlot = 'official';
        avatarBadgeSlot.setAttribute('aria-hidden', 'true');
        avatarBadgeSlot.hidden = true;
        avatarButton.append(avatarBadgeSlot);
        const identity = document.createElement('div');
        identity.className = 'community-profile-identity';
        const nameRow = document.createElement('div');
        nameRow.className = 'community-profile-name-row';
        const displayName = document.createElement('div');
        displayName.className = 'community-profile-name';
        displayName.textContent = typeof cachedProfile.nickname === 'string' ? cachedProfile.nickname : '';
        if (!displayName.textContent.trim() && cachedProfile.isOwnProfile === true) displayName.textContent = canonicalUsername;
        displayName.hidden = !displayName.textContent;
        appendNicknameBadges(nameRow, canonicalUsername, { profileIdentity: true, hasSponsorBadge: cachedProfile.hasSponsorBadge === true });
        nameRow.append(displayName);
        const usernameHandle = document.createElement('div');
        usernameHandle.className = 'community-profile-username';
        usernameHandle.textContent = `@${canonicalUsername}`;
        identity.append(nameRow, usernameHandle);
        const identityGroup = document.createElement('div');
        identityGroup.className = 'community-profile-identity-group';
        const menuToggle = document.createElement('button');
        menuToggle.type = 'button';
        menuToggle.className = 'community-profile-menu-toggle';
        menuToggle.setAttribute('data-i18n-aria-label', 'communityPostOptions');
        menuToggle.setAttribute('aria-label', window.SiteI18n && typeof window.SiteI18n.translate === 'function'
            ? window.SiteI18n.translate('communityPostOptions', undefined, 'community')
            : 'More options');
        const menuIcon = document.createElement('img');
        menuIcon.src = '/resource/icon/bootstrap-icons/three-dots-vertical.svg';
        menuIcon.alt = '';
        menuIcon.setAttribute('aria-hidden', 'true');
        menuToggle.append(menuIcon);
        if (hasEchoBadge) {
            identityGroup.classList.add('has-organization-badge');
            identityGroup.append(identity, menuToggle);
        } else {
            identityGroup.append(identity, menuToggle);
        }
        avatarRow.append(avatarButton, identityGroup);
        const description = document.createElement('p');
        description.className = 'community-profile-description';
        setProfileDescription(description, cachedProfile.description);
        const divider = document.createElement('div');
        divider.className = 'community-profile-posts-divider';
        const exampleActions = document.createElement('div');
        exampleActions.className = 'community-profile-example-actions';
        exampleActions.setAttribute('role', 'tablist');
        exampleActions.setAttribute('aria-label', translate('communityProfileSections'));
        exampleActions.setAttribute('data-i18n-aria-label', 'communityProfileSections');
        activeProfileHistoryUrl = window.location.href;
        const activeTag = profileTagFromLocation();
        const exampleTabs = [
            { tag: 'feed', icon: 'card-heading', label: 'communityProfileTabFeed' },
            { tag: 'badge', icon: 'award', label: 'communityProfileTabBadge' },
            { tag: 'description', icon: 'file-earmark-person', label: 'communityProfileTabDescription' }
        ];
        for (const tab of exampleTabs) {
            const exampleButton = document.createElement('button');
            exampleButton.type = 'button';
            exampleButton.className = 'community-home-button community-home-example-button community-profile-example-button';
            exampleButton.dataset.profileTag = tab.tag;
            exampleButton.id = `communityProfileTab-${tab.tag}`;
            exampleButton.setAttribute('role', 'tab');
            exampleButton.setAttribute('aria-label', translate(tab.label));
            exampleButton.setAttribute('data-i18n-aria-label', tab.label);
            exampleButton.setAttribute('aria-selected', String(activeTag === tab.tag));
            exampleButton.setAttribute('aria-controls', `communityProfilePanel-${tab.tag}`);
            exampleButton.setAttribute('tabindex', activeTag === tab.tag ? '0' : '-1');
            const icon = document.createElement('span');
            icon.className = 'community-profile-example-icon';
            icon.setAttribute('aria-hidden', 'true');
            const iconMask = `url("/resource/icon/bootstrap-icons/${tab.icon}.svg")`;
            icon.style.maskImage = iconMask;
            icon.style.webkitMaskImage = iconMask;
            exampleButton.append(icon);
            bindExampleButtonFeedback(exampleButton);
            exampleButton.addEventListener('click', () => navigateToProfileTag(tab.tag));
            exampleButton.addEventListener('keydown', event => {
                const tabs = Array.from(exampleActions.querySelectorAll('.community-profile-example-button'));
                const currentIndex = tabs.indexOf(exampleButton);
                let nextIndex = currentIndex;
                if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
                else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
                else if (event.key === 'Home') nextIndex = 0;
                else if (event.key === 'End') nextIndex = tabs.length - 1;
                else return;
                event.preventDefault();
                tabs[nextIndex].focus({ preventScroll: true });
                navigateToProfileTag(tabs[nextIndex].dataset.profileTag);
            });
            exampleActions.append(exampleButton);
        }
        divider.append(exampleActions);
        const personalInfoPanel = document.createElement('section');
        personalInfoPanel.className = 'community-profile-tab-panel community-profile-info-panel';
        personalInfoPanel.id = 'communityProfilePanel-description';
        personalInfoPanel.dataset.profileTabPanel = 'description';
        personalInfoPanel.setAttribute('role', 'tabpanel');
        personalInfoPanel.setAttribute('aria-labelledby', 'communityProfileTab-description');
        personalInfoPanel.setAttribute('aria-label', translate('communityProfileTabDescription'));
        personalInfoPanel.hidden = activeTag !== 'description';
        const personalInfoList = document.createElement('dl');
        personalInfoList.className = 'community-profile-info-list';
        for (const item of [
            { field: 'birthDate', label: 'communityProfileBirthday' },
            { field: 'gender', label: 'communityProfileGender' }
        ]) {
            const row = document.createElement('div');
            row.className = 'community-profile-info-row';
            const label = document.createElement('dt');
            label.setAttribute('data-i18n', item.label);
            label.textContent = translate(item.label);
            const value = document.createElement('dd');
            value.dataset.profileInfo = item.field;
            value.dataset.profileValue = '';
            row.append(label, value);
            personalInfoList.append(row);
        }
        personalInfoPanel.append(personalInfoList);
        setProfilePersonalInfo(personalInfoPanel, cachedProfile);
        const badgesPanel = document.createElement('section');
        badgesPanel.className = 'community-profile-tab-panel community-profile-badges-panel';
        badgesPanel.id = 'communityProfilePanel-badge';
        badgesPanel.dataset.profileTabPanel = 'badge';
        badgesPanel.setAttribute('role', 'tabpanel');
        badgesPanel.setAttribute('aria-labelledby', 'communityProfileTab-badge');
        badgesPanel.setAttribute('aria-label', translate('communityProfileTabBadge'));
        badgesPanel.hidden = activeTag !== 'badge';
        if (hasEchoBadge) {
            avatarBadgeSlot.hidden = false;
            avatarBadgeSlot.append(createOfficialVerificationBadge());
            badgesPanel.classList.add('has-badges');
            const organizationBadge = document.createElement('span');
            organizationBadge.className = 'community-profile-badge community-profile-badge-organization';
            organizationBadge.dataset.badgeCategory = 'organization';
            organizationBadge.append(createEchoOrganizationBadge('community-profile-badge-organization-icon'));
            badgesPanel.append(organizationBadge, createOfficialVerificationBadge());
        }
        if (hasEmployeeBadge) {
            badgesPanel.classList.add('has-badges');
            badgesPanel.append(createOfficialEmployeeBadge());
        }
        if (hasMembershipBadge || cachedProfile.hasSponsorBadge === true) {
            badgesPanel.classList.add('has-badges');
            const communityBadgeRow = document.createElement('div');
            communityBadgeRow.className = 'community-profile-badges-community-row';
            if (hasMembershipBadge) communityBadgeRow.append(createCommunityMembershipBadge());
            if (cachedProfile.hasSponsorBadge === true) communityBadgeRow.append(markSponsorAwardBadge(createCommunityCareBadge()));
            badgesPanel.append(communityBadgeRow);
        }
        initializeBadgeDetails(badgesPanel);
        if (!badgesPanel.children.length) {
            const badgesEmptyState = document.createElement('p');
            badgesEmptyState.className = 'community-profile-badges-empty';
            badgesEmptyState.setAttribute('data-i18n', 'communityProfileNoBadges');
            badgesEmptyState.textContent = translate('communityProfileNoBadges');
            badgesPanel.append(badgesEmptyState);
        }
        const postsSection = document.createElement('section');
        postsSection.className = 'community-profile-tab-panel community-profile-posts-section';
        postsSection.id = 'communityProfilePanel-feed';
        postsSection.dataset.profileTabPanel = 'feed';
        postsSection.setAttribute('role', 'tabpanel');
        postsSection.setAttribute('aria-labelledby', 'communityProfileTab-feed');
        postsSection.hidden = activeTag !== 'feed';
        postsSection.setAttribute('aria-label', translate('communityUpdatesLabel'));
        const status = document.createElement('p');
        status.className = 'community-profile-posts-status';
        status.setAttribute('role', 'status');
        status.hidden = true;
        const list = document.createElement('div');
        list.className = 'community-home-posts community-profile-posts';
        list.setAttribute('role', 'feed');
        list.setAttribute('aria-busy', 'false');
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'community-home-button community-home-button-secondary community-profile-posts-more';
        more.textContent = translate('communityLoadMoreAction');
        more.hidden = true;
        more.addEventListener('click', () => loadProfilePosts({ append: profilePostsLoaded }));
        postsSection.append(status, list, more);
        layout.append(cover, avatarRow, description, divider, personalInfoPanel, badgesPanel, postsSection);
        return layout;
    }

    function preserveProfileHandlePrefixOnCopy(event) {
        const selection = window.getSelection && window.getSelection();
        const handle = document.querySelector('.community-profile-username');
        if (!selection || selection.isCollapsed || !handle || !event.clipboardData) return;
        if (!handle.contains(selection.anchorNode) || !handle.contains(selection.focusNode)) return;

        const fullHandle = (handle.textContent || '').trim();
        if (!fullHandle.startsWith('@') || selection.toString() !== fullHandle.slice(1)) return;
        try {
            event.clipboardData.setData('text/plain', fullHandle);
            event.preventDefault();
        } catch (_) {}
    }
    document.addEventListener('copy', preserveProfileHandlePrefixOnCopy);

    const initialProfileMatch = window.location.pathname.match(/^\/community\/profile\/@([^/]+)\/?$/);
    let initialProfileUsername = initialProfileMatch ? initialProfileMatch[1] : '';
    try { initialProfileUsername = decodeURIComponent(initialProfileUsername); } catch (_) {}

    function syncProfileSponsorBadges(profileMain, profile) {
        if (!profileMain || !profile || typeof profile !== 'object') return;
        const username = profile.handle || profile.username || '';
        const shouldShowSponsorBadge = profile.hasSponsorBadge === true;
        const nameRow = profileMain.querySelector('.community-profile-name-row');
        if (nameRow) {
            nameRow.querySelectorAll('.community-profile-badge-community-name')
                .forEach(badge => { if (!shouldShowSponsorBadge) badge.remove(); });
            let nameBadge = nameRow.querySelector('.community-profile-badge-community-name');
            if (shouldShowSponsorBadge && nameBadge) markSponsorAwardBadge(nameBadge);
            if (shouldShowSponsorBadge && !nameBadge) {
                const currentBadges = nameRow.querySelectorAll('.community-profile-organization-logo-container, .community-profile-badge-employee-name, .community-profile-badge-membership-name, .community-profile-badge-community-name');
                if (currentBadges.length < 2) {
                    nameBadge = markSponsorAwardBadge(createCommunityCareBadge('community-profile-badge-community-name'));
                    nameBadge.setAttribute('role', 'button');
                    nameBadge.setAttribute('tabindex', '0');
                    nameBadge.setAttribute('aria-expanded', 'false');
                    nameRow.insertBefore(nameBadge, nameRow.querySelector('.community-profile-name'));
                }
            }
        }

        const panel = profileMain.querySelector('.community-profile-badges-panel');
        if (!panel) return;
        panel.querySelectorAll('.community-profile-badge-community')
            .forEach(badge => { if (!shouldShowSponsorBadge) badge.remove(); });
        let panelBadge = panel.querySelector('.community-profile-badge-community');
        if (shouldShowSponsorBadge && panelBadge) markSponsorAwardBadge(panelBadge);
        if (shouldShowSponsorBadge && !panelBadge) {
            panel.querySelector('.community-profile-badges-empty')?.remove();
            let row = panel.querySelector('.community-profile-badges-community-row');
            if (!row) {
                row = document.createElement('div');
                row.className = 'community-profile-badges-community-row';
                panel.append(row);
            }
            panelBadge = markSponsorAwardBadge(createCommunityCareBadge());
            panelBadge.setAttribute('role', 'button');
            panelBadge.setAttribute('tabindex', '0');
            panelBadge.setAttribute('aria-expanded', 'false');
            row.append(panelBadge);
        }
        const communityRow = panel.querySelector('.community-profile-badges-community-row');
        if (communityRow && !communityRow.querySelector('.community-profile-badge')) communityRow.remove();
        if (panel.querySelector('.community-profile-badge')) {
            panel.classList.add('has-badges');
            panel.querySelector('.community-profile-badges-empty')?.remove();
        } else {
            panel.classList.remove('has-badges');
            if (!panel.querySelector('.community-profile-badges-empty')) {
                const emptyState = document.createElement('p');
                emptyState.className = 'community-profile-badges-empty';
                emptyState.setAttribute('data-i18n', 'communityProfileNoBadges');
                emptyState.textContent = translate('communityProfileNoBadges');
                panel.append(emptyState);
            }
        }
    }

    function loadProfileAvatar(profileMain, username) {
        if (!username) return;
        const requestSequence = ++profileLoadSequence;
        fetch(`/community-api/posts/profile/${encodeURIComponent(username)}`, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: { Accept: 'application/json' }
        }).then(response => response.json()).then(data => {
            const currentHandle = window.location.pathname.match(/^\/community\/profile\/@([^/]+)\/?$/);
            if (requestSequence !== profileLoadSequence || !data || data.success !== true || !currentHandle || profileMain !== document.getElementById('mainContent')) return;
            let currentUsername = currentHandle[1];
            try { currentUsername = decodeURIComponent(currentUsername); } catch (_) {}
            if (currentUsername.toLocaleLowerCase() !== username.toLocaleLowerCase()) return;
            if (ownProfileSnapshot && sameIdentity(data, ownProfileSnapshot)) {
                const hasSponsorBadge = data.hasSponsorBadge === true;
                data = { ...data, ...ownProfileSnapshot, hasSponsorBadge };
            }
            const profileCover = profileMain.querySelector('.community-profile-cover');
            if (profileCover) {
                profileCover.classList.toggle('is-own-profile', data.isOwnProfile === true);
                const editButton = profileCover.querySelector('.community-profile-cover-edit-button');
                const saveButton = profileCover.querySelector('.community-profile-cover-save-button');
                if (editButton) editButton.disabled = data.isOwnProfile !== true;
                if (saveButton) saveButton.disabled = data.isOwnProfile !== true;
            }
            const avatar = profileMain.querySelector('.community-profile-avatar');
            if (avatar && (data.avatarUrl || data.avatarPresent !== true)) {
                // The profile endpoint is authoritative, including an explicit null.
                const source = safeAvatarUrl(data.avatarUrl);
                avatar.communityAvatarCleared = !source;
                rememberProfileAvatar(data, username, source);
                if (avatar.communityAvatarCleared && borrowedProfileAvatar
                    && borrowedProfileAvatar.image.parentElement === avatar) {
                    setAvatar(borrowedProfileAvatar.sourceAvatar, data.nickname || username, null);
                }
                setAvatar(avatar, data.nickname || username, source, { preserveExisting: Boolean(source), preserveInitial: true });
                if (avatar.communityAvatarCleared) syncProfilePostAvatars(avatar);
            }
            const canonicalUsername = typeof data.handle === 'string' && data.handle.trim() ? data.handle.trim() : username;
            const displayName = typeof data.nickname === 'string' && data.nickname.trim() ? data.nickname.trim() : canonicalUsername;
            const nameElement = profileMain.querySelector('.community-profile-name');
            const handleElement = profileMain.querySelector('.community-profile-username');
            if (nameElement) {
                nameElement.textContent = displayName;
                nameElement.hidden = !displayName;
            }
            if (handleElement) handleElement.textContent = `@${canonicalUsername}`;
            const descriptionElement = profileMain.querySelector('.community-profile-description');
            setProfileDescription(descriptionElement, data.description);
            setProfilePersonalInfo(profileMain.querySelector('.community-profile-info-panel'), data);
            syncProfileSponsorBadges(profileMain, data);
            profileDataLoaded = true;
        }).catch(() => {});
    }

    const endpoint = '/community-api/posts';
    const maxCharacters = 5000;
    const pageSize = 20;
    const form = document.getElementById('communityPostForm');
    const mainContent = document.getElementById('mainContent');
    const communityFeedPage = mainContent && mainContent.querySelector('.community-home-page');
    const communityFriendTabPage = document.getElementById('communityFriendTabView');
    const communityFriendOptionLinks = Array.from(document.querySelectorAll('.community-friend-option-link[data-community-friend-option]'));
    const communityFriendListPanel = document.getElementById('communityFriendListPanel');
    const communityFriendRequestsPanel = document.getElementById('communityFriendRequestsPanel');
    const communityFriendSearchPanel = document.getElementById('communityFriendSearchPanel');
    const communityFriendSearchInput = document.getElementById('communityFriendSearchInput');
    const communityFriendSearchControl = document.getElementById('communityFriendSearchControl');
    const communityFriendSearchUnderline = document.getElementById('communityFriendSearchUnderline');
    if (communityFriendSearchInput && communityFriendSearchControl && communityFriendSearchUnderline) {
        const hideFriendSearchUnderline = () => {
            communityFriendSearchUnderline.hidden = true;
        };
        communityFriendSearchInput.addEventListener('focus', () => {
            communityFriendSearchUnderline.hidden = false;
        });
        communityFriendSearchInput.addEventListener('blur', hideFriendSearchUnderline);
        const handleFriendSearchPointerStart = event => {
            if (communityFriendSearchControl.contains(event.target)) {
                // A mobile keyboard or window can close without moving DOM focus.
                if (document.activeElement === communityFriendSearchInput) communityFriendSearchUnderline.hidden = false;
                return;
            }
            hideFriendSearchUnderline();
            if (document.activeElement === communityFriendSearchInput) communityFriendSearchInput.blur();
        };
        document.addEventListener('pointerdown', handleFriendSearchPointerStart, true);
        document.addEventListener('touchstart', handleFriendSearchPointerStart, { capture: true, passive: true });
        window.addEventListener('blur', hideFriendSearchUnderline);
        window.addEventListener('pagehide', hideFriendSearchUnderline);
        window.addEventListener('resize', () => {
            if (document.activeElement !== communityFriendSearchInput) hideFriendSearchUnderline();
        });
    }
    const communityFriendRequestsList = document.getElementById('communityFriendRequestsList');
    const communityFriendRequestsEmpty = document.getElementById('communityFriendRequestsEmpty');
    const communityFriendRequestsStatus = document.getElementById('communityFriendRequestsStatus');
    const communityFriendRequestsRetry = document.getElementById('communityFriendRequestsRetry');
    const communitySearchTabPage = document.getElementById('communitySearchTabView');
    const communityFriendList = document.getElementById('communityFriendList');
    const communityFriendStatus = document.getElementById('communityFriendStatus');
    const communityFriendRetry = document.getElementById('communityFriendRetry');
    const communityGroupTabPage = document.getElementById('communityGroupTabView');
    const communityNotificationButton = document.getElementById('communityNotificationsButton');
    const communityNotificationPage = document.getElementById('communityNotificationTabView');
    const communityNotificationList = document.getElementById('communityNotificationList');
    const communityNotificationStatus = document.getElementById('communityNotificationStatus');
    const communityNotificationEmpty = document.getElementById('communityNotificationEmpty');
    const communityNotificationRetry = document.getElementById('communityNotificationRetry');
    const communityNotificationPermissionPrompt = document.getElementById('communityNotificationPermissionPrompt');
    const communityNotificationPermissionStatus = document.getElementById('communityNotificationPermissionStatus');
    const communityNotificationPermissionAllow = document.getElementById('communityNotificationPermissionAllow');
    const communityNotificationPermissionClose = document.getElementById('communityNotificationPermissionClose');
    const communityNotificationPermissionSnoozeKey = 'community-notification-permission-prompt-snoozed-until-v1';
    const communityNotificationPermissionSnoozeDuration = 7 * 24 * 60 * 60 * 1000;
    let communityPushSubscriptionSyncState = 'unknown';
    let communityPushSubscriptionGeneration = 0;
    let communityPushFeedbackGeneration = 0;
    let communityPushSubscribeInFlight = false;
    let communityPushActiveAttempt = null;
    let communityPushFeedbackKey = null;
    let communityPushDiagnosticCode = '';
    let communityNotificationSnoozedUntil = 0;
    const communityPushStages = new Set([
        'permission', 'vapid_fetch', 'vapid_response', 'vapid_key_validation',
        'service_worker_register', 'service_worker_ready', 'service_worker_get_registration',
        'push_subscription_lookup', 'push_subscription_replace', 'push_manager_subscribe',
        'subscription_save', 'subscription_check', 'subscription_setup'
    ]);
    const communityPushErrorNames = new Set([
        'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError',
        'AbortError', 'ConstraintError', 'DataCloneError', 'DataError', 'EncodingError',
        'InvalidAccessError', 'InvalidStateError', 'NetworkError', 'NotAllowedError',
        'NotFoundError', 'NotReadableError', 'NotSupportedError', 'OperationError',
        'QuotaExceededError', 'SecurityError', 'TimeoutError', 'UnknownError'
    ]);
    const communityBottomTabLinks = Array.from(document.querySelectorAll('.community-home-bottom-nav-item[data-community-tab]'));
    const communityBottomNavInner = document.querySelector('.community-home-bottom-nav-inner');
    const communityBottomTabViewSnapshots = new Map();

    function initializeCommunityDesktopNavTooltip() {
        const nav = document.querySelector('.community-home-bottom-nav');
        if (!nav || typeof window.matchMedia !== 'function') return;
        const desktopHoverQuery = window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)');

        const tooltip = document.createElement('div');
        tooltip.className = 'community-home-nav-tooltip';
        tooltip.setAttribute('aria-hidden', 'true');
        const tooltipText = document.createElement('span');
        tooltipText.className = 'community-home-nav-tooltip-text';
        tooltip.append(tooltipText);
        document.body.append(tooltip);

        let activeLink = null;
        let isVisible = false;
        let showTimer = 0;
        let hideTimer = 0;
        let textTimer = 0;
        let textGeneration = 0;

        const linkFromTarget = target => target instanceof Element
            ? target.closest('.community-home-bottom-nav-item[data-community-tab]') : null;
        const labelForLink = link => link.querySelector('span[data-i18n]')?.textContent.trim()
            || link.getAttribute('aria-label') || '';

        function positionTooltip(link) {
            const navRect = nav.getBoundingClientRect();
            const linkRect = link.getBoundingClientRect();
            tooltip.style.left = `${linkRect.left + linkRect.width / 2}px`;
            tooltip.style.top = `${navRect.bottom + 8}px`;
        }

        function setTooltipText(label, animate) {
            if (tooltipText.textContent === label) return;
            window.clearTimeout(textTimer);
            const generation = ++textGeneration;
            if (!animate || !isVisible || !tooltipText.textContent) {
                tooltipText.textContent = label;
                tooltipText.classList.remove('is-fading');
                return;
            }
            tooltipText.classList.add('is-fading');
            textTimer = window.setTimeout(() => {
                if (generation !== textGeneration) return;
                tooltipText.textContent = label;
                const reveal = () => {
                    if (generation === textGeneration) tooltipText.classList.remove('is-fading');
                };
                if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(reveal);
                else window.setTimeout(reveal, 0);
            }, 90);
        }

        function activateLink(link) {
            if (!link) return;
            window.clearTimeout(hideTimer);
            hideTimer = 0;
            if (activeLink === link) return;
            activeLink = link;
            positionTooltip(link);
            if (isVisible) {
                setTooltipText(labelForLink(link), true);
                return;
            }
            window.clearTimeout(showTimer);
            showTimer = window.setTimeout(() => {
                if (activeLink !== link) return;
                positionTooltip(link);
                setTooltipText(labelForLink(link), false);
                isVisible = true;
                tooltip.classList.add('is-visible');
            }, 1000);
        }

        function scheduleTooltipHide() {
            window.clearTimeout(showTimer);
            showTimer = 0;
            activeLink = null;
            window.clearTimeout(hideTimer);
            hideTimer = window.setTimeout(() => {
                if (activeLink) return;
                tooltip.classList.remove('is-visible');
                isVisible = false;
            }, 120);
        }

        function dismissTooltip() {
            window.clearTimeout(showTimer);
            window.clearTimeout(hideTimer);
            window.clearTimeout(textTimer);
            showTimer = 0;
            hideTimer = 0;
            textTimer = 0;
            textGeneration += 1;
            activeLink = null;
            isVisible = false;
            tooltip.classList.remove('is-visible');
            tooltipText.classList.remove('is-fading');
        }

        nav.addEventListener('click', event => {
            if (!desktopHoverQuery.matches || !linkFromTarget(event.target)) return;
            dismissTooltip();
        }, true);

        nav.addEventListener('pointerover', event => {
            if (!desktopHoverQuery.matches || event.pointerType !== 'mouse') return;
            const link = linkFromTarget(event.target);
            if (link) activateLink(link);
        });
        nav.addEventListener('pointerout', event => {
            if (!desktopHoverQuery.matches || event.pointerType !== 'mouse') return;
            const currentLink = linkFromTarget(event.target);
            if (!currentLink) return;
            const nextLink = linkFromTarget(event.relatedTarget);
            if (nextLink) {
                if (nextLink !== currentLink) activateLink(nextLink);
                return;
            }
            scheduleTooltipHide();
        });
        nav.addEventListener('focusin', event => {
            if (!desktopHoverQuery.matches) return;
            const link = linkFromTarget(event.target);
            if (link) activateLink(link);
        });
        nav.addEventListener('focusout', event => {
            if (!desktopHoverQuery.matches) return;
            const nextLink = linkFromTarget(event.relatedTarget);
            if (nextLink) activateLink(nextLink);
            else scheduleTooltipHide();
        });
        window.addEventListener('resize', () => {
            if (isVisible && activeLink) positionTooltip(activeLink);
        });
        window.addEventListener('site:languagechange', () => {
            if (isVisible && activeLink) setTooltipText(labelForLink(activeLink), true);
        });
        const handleDesktopHoverModeChange = event => {
            if (event.matches) return;
            window.clearTimeout(showTimer);
            window.clearTimeout(hideTimer);
            window.clearTimeout(textTimer);
            activeLink = null;
            isVisible = false;
            tooltip.classList.remove('is-visible');
            tooltipText.classList.remove('is-fading');
        };
        if (typeof desktopHoverQuery.addEventListener === 'function') desktopHoverQuery.addEventListener('change', handleDesktopHoverModeChange);
        else if (typeof desktopHoverQuery.addListener === 'function') desktopHoverQuery.addListener(handleDesktopHoverModeChange);
    }

    const textarea = document.getElementById('communityPostContent');
    const composeTrigger = document.getElementById('communityComposeOpen');
    const composerModal = document.getElementById('communityPostDialog');
    const composerDialog = composerModal && composerModal.querySelector('.language-dialog');
    const composerCloseButton = document.getElementById('communityComposeClose');
    const visibilityConfirmationModal = document.getElementById('communityHideConfirmDialog');
    const visibilityConfirmationHeading = document.getElementById('communityHideConfirmHeading');
    const visibilityConfirmationDescription = document.getElementById('communityHideConfirmDescription');
    const visibilityConfirmationCloseButton = document.getElementById('communityHideConfirmClose');
    const visibilityConfirmationCancelButton = document.getElementById('communityHideConfirmCancel');
    const visibilityConfirmationSubmitButton = document.getElementById('communityHideConfirmSubmit');
    const visibilityConfirmationStatus = document.getElementById('communityHideConfirmStatus');
    const deleteConfirmationModal = document.getElementById('communityDeleteConfirmDialog');
    const deleteConfirmationCloseButton = document.getElementById('communityDeleteConfirmClose');
    const deleteConfirmationCancelButton = document.getElementById('communityDeleteConfirmCancel');
    const deleteConfirmationSubmitButton = document.getElementById('communityDeleteConfirmSubmit');
    const deleteConfirmationStatus = document.getElementById('communityDeleteConfirmStatus');
    const submitButton = document.getElementById('communityPostSubmit');
    const postStatus = document.getElementById('communityPostStatus');
    const postStatusMessage = document.getElementById('communityPostStatusMessage');
    const postRegistrationLink = document.getElementById('communityPostRegistrationLink');
    const dialogStatus = document.getElementById('communityPostDialogStatus');
    const viewerAvatar = document.getElementById('communityViewerAvatar');
    const sidebarProfileAvatar = document.getElementById('communitySidebarProfileAvatar');
    const sidebarProfileName = document.getElementById('communitySidebarProfileName');
    const postsElement = document.getElementById('communityPosts');
    const postsStatus = document.getElementById('communityPostsStatus');
    const postsStatusMessage = document.getElementById('communityPostsStatusMessage');
    const postsRegistrationLink = document.getElementById('communityPostsRegistrationLink');
    const commentsSection = document.getElementById('communityPostCommentsSection');
    const commentsHeading = document.getElementById('communityCommentsHeading');
    const commentsPanel = document.getElementById('communityCommentsPanel');
    const dislikeHintCard = document.getElementById('communityDislikeHintCard');
    const dislikeHintMessage = document.getElementById('communityDislikeHintMessage');
    const dislikeHintDontShowAgain = document.getElementById('communityDislikeHintDontShowAgain');
    const dislikeHintClose = document.getElementById('communityDislikeHintClose');
    const friendRequestToast = document.getElementById('communityFriendRequestToast');
    const friendRequestToastMessage = document.getElementById('communityFriendRequestToastMessage');
    const friendRequestToastUndo = document.getElementById('communityFriendRequestToastUndo');
    const friendRequestToastClose = document.getElementById('communityFriendRequestToastClose');
    const postDetailView = document.getElementById('communityPostDetail');
    const postDetailBack = document.getElementById('communityPostDetailBack');
    const postDetailStatus = document.getElementById('communityPostDetailStatus');
    const postDetailContent = document.getElementById('communityPostDetailContent');

    if (!form || !textarea || !composeTrigger || !composerModal || !composerDialog || !composerCloseButton || !visibilityConfirmationModal || !visibilityConfirmationHeading || !visibilityConfirmationDescription || !visibilityConfirmationCloseButton || !visibilityConfirmationCancelButton || !visibilityConfirmationSubmitButton || !deleteConfirmationModal || !deleteConfirmationCloseButton || !deleteConfirmationCancelButton || !deleteConfirmationSubmitButton || !submitButton || !postsElement || !commentsSection || !commentsHeading || !commentsPanel || !postDetailView || !postDetailBack || !postDetailStatus || !postDetailContent) return;

    function normalizePostId(value) {
        return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
            ? value.toLowerCase()
            : null;
    }

    function postIdFromLocation() {
        return normalizePostId(new URL(window.location.href).searchParams.get('post'));
    }

    const requestedPostId = new URL(window.location.href).searchParams.get('post');
    const initialDetailPostId = normalizePostId(requestedPostId);
    let posts = [];
    function findCachedCommunityProfile(username) {
        const normalizedUsername = String(username || '').trim().replace(/^@+/, '').toLocaleLowerCase();
        if (!normalizedUsername) return null;
        if (ownProfileSnapshot && identityKey(ownProfileSnapshot.handle) === identityKey(username)) return ownProfileSnapshot;
        const availablePosts = detailOnlyPost ? [...posts, detailOnlyPost] : posts;
        const matchingPosts = availablePosts.filter(post => typeof post.handle === 'string'
            && post.handle.trim().replace(/^@+/, '').toLocaleLowerCase() === normalizedUsername);
        if (!matchingPosts.length) {
            if (currentViewer && typeof currentViewer.handle === 'string'
                && currentViewer.handle.trim().replace(/^@+/, '').toLocaleLowerCase() === normalizedUsername) {
                return { username: currentViewer.username, handle: currentViewer.handle.trim().replace(/^@+/, ''), avatarUrl: currentViewer.avatarUrl,
                    hasSponsorBadge: currentViewer.hasSponsorBadge === true };
            }
            return null;
        }
        const nicknamePost = matchingPosts.find(post => {
            const author = typeof post.author === 'string' ? post.author.trim() : '';
            const postHandle = typeof post.handle === 'string' ? post.handle.trim().replace(/^@+/, '') : '';
            return author && postHandle && author !== postHandle;
        }) || matchingPosts[0];
        const canonicalUsername = typeof nicknamePost.handle === 'string' && nicknamePost.handle.trim()
            ? nicknamePost.handle.trim().replace(/^@+/, '')
            : String(username || '').trim().replace(/^@+/, '');
        const author = typeof nicknamePost.author === 'string' ? nicknamePost.author.trim() : '';
        const nickname = author && author !== canonicalUsername ? author : '';
        const avatarPost = matchingPosts.find(post => safeAvatarUrl(post.avatarUrl)) || nicknamePost;
        return { username: nicknamePost.username, handle: canonicalUsername, nickname, avatarUrl: safeAvatarUrl(avatarPost.avatarUrl),
            hasSponsorBadge: matchingPosts.some(post => post.hasSponsorBadge === true) };
    }
    let nextCursor = null;
    let loadedPostMode = null;
    let currentViewer = null;
    let ownProfileSnapshot = null;
    const clearedProfileAvatars = [];
    let generatedViewTooltipId = 0;
    const viewTooltipCloseTimers = new WeakMap();
    let viewTooltipScrollGestureUntil = 0;
    const locallyPublishedPosts = new Map();
    let started = false;
    let hasLoaded = false;
    let isLoading = false;
    let isPosting = false;
    let registrationRequired = false;
    let composerReturnFocus = null;
    let composerScrollLockState = null;
    let visibilityConfirmationReturnFocus = null;
    let visibilityConfirmationScrollLockState = null;
    let pendingVisibilityConfirmation = null;
    let visibilityConfirmationStatusKey = null;
    let isChangingVisibility = false;
    let deleteConfirmationReturnFocus = null;
    let deleteConfirmationScrollLockState = null;
    let pendingDeleteConfirmation = null;
    let deleteConfirmationStatusKey = null;
    let isDeletingPost = false;
    let backdropPressStartedInInputMode = false;
    let postStatusKey = null;
    let dialogStatusKey = null;
    let postsStatusKey = null;
    const postMenuCloseTimers = new WeakMap();
    const interactionStates = new Map();
    const friendRequestOverrides = new Map();
    const pendingFriendRequests = new Set();
    const pendingFriendRemovals = new Set();
    const friendRequestToastDelayMs = 5000;
    const friendRequestToastResetMs = 150;
    let pendingFriendRequestSchedule = null;
    let friendRequestToastHideTimer = null;
    let friendRequestToastEntryAnimation = null;
    let friendRequestToastSwipeGesture = null;
    let communityNotificationItems = [];
    let communityFriendItems = [];
    let communityNotificationLoadPromise = null;
    let communityNotificationLoadSequence = 0;
    let communityNotificationsLoaded = false;
    const requestedViewPostIds = new Set();
    const pendingViewTimers = new Map();
    let postViewObserver = null;
    let pendingCommentsFocusPostId = null;
    let activeDetailPostId = initialDetailPostId;
    let detailOnlyPost = null;
    let postDetailStatusKey = initialDetailPostId ? 'communityLoadingPosts' : null;
    let detailLoadSequence = 0;
    const scrollEpochStorageKey = 'community-scroll-reload-epoch';
    const topScrollPosition = () => ({ windowX: 0, windowY: 0, mainContentScrollTop: 0 });
    function readScrollEpoch() {
        try { return window.sessionStorage?.getItem(scrollEpochStorageKey) || '0'; } catch (_) { return '0'; }
    }
    function isReloadNavigation() {
        try {
            const navigation = window.performance?.getEntriesByType?.('navigation')?.[0];
            if (navigation && navigation.type) return navigation.type === 'reload';
            return window.performance?.navigation?.type === 1;
        } catch (_) { return false; }
    }
    function isHistoryNavigation() {
        try {
            const navigation = window.performance?.getEntriesByType?.('navigation')?.[0];
            if (navigation && navigation.type) return navigation.type === 'back_forward';
            return window.performance?.navigation?.type === 2;
        } catch (_) { return false; }
    }
    const communityNotificationReturnStorageKey = 'community-notification-return-location-v1';
    function safeCommunityNotificationReturnLocation(value) {
        try {
            const current = new URL(window.location.href);
            const destination = new URL(value, current.origin);
            if (destination.origin !== current.origin
                || !(destination.pathname === '/community' || destination.pathname.startsWith('/community/'))
                || destination.pathname.startsWith('/community/sso/')) return null;
            if (destination.pathname === '/community' && destination.searchParams.get('tab') === 'notification') return null;
            return `${destination.pathname}${destination.search}${destination.hash}`;
        } catch (_) { return null; }
    }
    function storeCommunityNotificationReturnLocation(value) {
        const location = safeCommunityNotificationReturnLocation(value);
        if (!location) return null;
        try {
            window.sessionStorage?.setItem(communityNotificationReturnStorageKey,
                JSON.stringify({ url: location, savedAt: Date.now() }));
        } catch (_) {}
        return location;
    }
    function storedCommunityNotificationReturnLocation() {
        try {
            const value = window.sessionStorage?.getItem(communityNotificationReturnStorageKey);
            if (!value) return null;
            const saved = JSON.parse(value);
            if (!saved || !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > 12 * 60 * 60 * 1000) return null;
            return safeCommunityNotificationReturnLocation(saved.url);
        } catch (_) { return null; }
    }
    function clearCommunityNotificationReturnLocation() {
        try { window.sessionStorage?.removeItem(communityNotificationReturnStorageKey); } catch (_) {}
    }
    function previousCommunityNavigationLocation() {
        try {
            const navigation = window.navigation;
            const current = navigation?.currentEntry;
            const entries = navigation?.entries?.();
            return current && Array.isArray(entries) && current.index > 0 ? entries[current.index - 1]?.url || null : null;
        } catch (_) { return null; }
    }
    const initialUrl = new URL(window.location.href);
    const initialTab = initialUrl.searchParams.get('tab');
    if (initialTab === 'notification') {
        const stateReturnLocation = safeCommunityNotificationReturnLocation(window.history.state?.communityNotificationReturnLocation);
        if (isReloadNavigation()) {
            const returnLocation = stateReturnLocation || storedCommunityNotificationReturnLocation();
            if (returnLocation) {
                clearCommunityNotificationReturnLocation();
                if (stateReturnLocation) window.history.back();
                else if (typeof window.location.replace === 'function') window.location.replace(returnLocation);
                else window.location.assign(returnLocation);
            }
        } else if (!storedCommunityNotificationReturnLocation()) {
            const referrer = safeCommunityNotificationReturnLocation(document.referrer)
                || safeCommunityNotificationReturnLocation(previousCommunityNavigationLocation());
            if (referrer) storeCommunityNotificationReturnLocation(referrer);
        }
    }
    const initialFeedHome = ['/community', '/community.html'].includes(initialUrl.pathname)
        && (!initialTab || initialTab === 'feed' || initialTab === 'updates') && !initialDetailPostId;
    const reloadedAwayFromFeed = isReloadNavigation() && !initialFeedHome;
    let scrollEpoch = readScrollEpoch();
    if (reloadedAwayFromFeed) {
        scrollEpoch = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        try {
            if (window.sessionStorage) window.sessionStorage.setItem(scrollEpochStorageKey, scrollEpoch);
            else scrollEpoch = '0';
        } catch (_) { scrollEpoch = '0'; }
    }
    let savedFeedView = [];
    const storedProfileScroll = window.history.state && window.history.state.communityProfileReturnScroll;
    const storedProfileEpoch = window.history.state && window.history.state.communityProfileScrollEpoch;
    const storedProfileScrollIsCurrent = !reloadedAwayFromFeed
        && (storedProfileEpoch === scrollEpoch || (!storedProfileEpoch && scrollEpoch === '0'));
    const discardedStaleProfileScroll = Boolean(storedProfileScroll && !storedProfileScrollIsCurrent);
    let feedScrollPosition = reloadedAwayFromFeed || discardedStaleProfileScroll ? topScrollPosition() : null;
    let profileFeedScrollPosition = reloadedAwayFromFeed || discardedStaleProfileScroll ? topScrollPosition() : storedProfileScrollIsCurrent && storedProfileScroll
        && Number.isFinite(storedProfileScroll.windowX)
        && Number.isFinite(storedProfileScroll.windowY)
        && Number.isFinite(storedProfileScroll.mainContentScrollTop)
        ? {
            windowX: storedProfileScroll.windowX,
            windowY: storedProfileScroll.windowY,
            mainContentScrollTop: storedProfileScroll.mainContentScrollTop
        }
        : null;
    let profileFeedScrollRestorePending = false;
    let profileViewActive = Boolean(initialProfileMatch);
    let pendingProfileNavigation = null;
    let borrowedProfileAvatar = null;
    let profileLoadSequence = 0;
    let profileDataLoaded = false;
    let profilePosts = [];
    let profilePostsUsername = '';
    let profilePostsCursor = null;
    let profilePostsLoaded = false;
    let profilePostsLoading = false;
    let profilePostsStatusKey = null;
    let profilePostsSequence = 0;
    let profilePostsObserver = null;
    let suspendedProfileView = null;
    let feedNeedsRenderAfterProfileDetail = false;
    let viewerRenderPending = false;
    const pendingScrollRestores = new Map();
    let activeScrollEntryId = null;
    let activeScrollEntryEpoch = '0';
    const communityDialogElements = [composerModal, visibilityConfirmationModal, deleteConfirmationModal];
    const fallbackText = {
        communityCharacterCount: '{count} / 5,000',
        communityPostAction: 'Post',
        communityPostingAction: 'Posting…',
        communityRefreshAction: 'Refresh',
        communityRefreshingAction: 'Refreshing…',
        communityLoadMoreAction: 'Load more',
        communityLoadingPosts: 'Loading updates…',
        communityEmptyPosts: 'No updates yet',
        communityEmptyDescription: 'Be the first to share something with the community.',
        communityFeedLoadError: 'Updates could not be loaded. Please try again.',
        communityPostPublishError: 'Your update could not be published. Please try again.',
        communityPostPublishSuccess: 'Your update has been published.',
        communityPostOptions: 'More options',
        communityHidePost: 'Hide',
        communityUnhidePost: 'Unhide',
        communityHideConfirmHeading: 'Hide this update?',
        communityHideConfirmDescription: 'Only you will be able to see this update. You can unhide it at any time.',
        communityUnhideConfirmHeading: 'Make this update visible again?',
        communityUnhideConfirmDescription: 'This update will be visible to the community again.',
        communityPostVisibilityError: 'This update’s visibility could not be changed. Please try again.',
        communityDeletePost: 'Delete',
        communityDeleteConfirm: 'Delete this update? This action cannot be undone.',
        communityDeletePostSuccess: 'Your update has been deleted.',
        communityDeletePostError: 'This update could not be deleted. Please try again.',
        communityPostRateLimit: 'You have posted several updates recently. Please try again later.',
        communityPostTooLong: 'Please keep your update to 5,000 characters or fewer.',
        communityRegistrationRequired: 'Complete Community registration before viewing or sharing updates.',
        communitySessionExpired: 'Your session has expired. Please sign in again.',
        communityPostingAs: 'Posting as {author}',
        communityUpdatesLabel: 'Community updates',
        communityProfileNoDescription: "They haven't added a bio yet.",
        communityProfileSections: 'Profile sections',
        communityProfileTabFeed: 'Feed',
        communityProfileTabBadge: 'Badges',
        communityProfileTabDescription: 'Personal information',
        communityProfileBirthday: 'Birthday',
        communityProfileGender: 'Gender',
        communityProfileGenderMale: 'Male',
        communityProfileGenderFemale: 'Female',
        communityProfileGenderPreferNotToSay: 'Prefer not to say',
        communityProfileNotProvided: 'Not provided',
        communityProfileNoBadges: 'No badges yet.',
        communityProfileBadgeOfficialVerified: 'Officially verified',
        communityProfileBadgeOfficialEmployee: 'Official tester badge',
        communityProfileBadgeCommunityCare: '2026 Sponsor',
        communityProfileBadgeMembership: 'Membership badge',
        communityProfileBadgeDetailOrganizationTitle: 'Echo Organization',
        communityProfileBadgeDetailOrganizationDescription: 'This badge identifies this account as part of the Echo organization.',
        communityProfileBadgeDetailVerifiedTitle: 'Echo Verified',
        communityProfileBadgeDetailVerifiedDescription: 'This account has been officially verified by Echo.',
        communityProfileBadgeDetailEmployeeTitle: 'Tester',
        communityProfileBadgeDetailEmployeeDescription: 'This badge recognises an official tester who evaluates new features, reports issues, and helps improve the community experience.',
        communityProfileBadgeDetailCareTitle: '2026 Sponsor',
        communityProfileBadgeDetailCareDescription: 'Awarded to members whose sponsorship supports the community and helps it continue to grow.',
        communityProfileBadgeDetailMembershipTitle: 'Community Member',
        communityProfileBadgeDetailMembershipDescription: 'This badge recognises this account as a member of the community.',
        communityPostLike: 'Like',
        communityPostDislike: 'Dislike',
        communityAddFriend: 'Add friend',
        communityFriendRequestCancel: 'Cancel friend request',
        communityFriendRequestToast: 'Your friend request will be sent shortly.',
        communityFriendRequestUndo: 'Undo',
        communityFriendRequestToastClose: 'Dismiss notification',
        communityFriendRemove: 'Remove friend',
        communityFriendRemoveError: 'Could not remove this friend. Please try again.',
        communityFriendRequestAccept: 'Accept request',
        communityNotificationDecline: 'Decline',
        communityNotificationDeclineError: 'Could not decline this friend request. Please try again.',
        communityFriendRequestError: 'Could not send the friend request. Please try again.',
        communityFriendRequestRateLimit: 'Too many friend requests. Please try again later.',
        communityFriendLoading: 'Loading friends…',
        communityFriendLoadError: 'Friends could not be loaded. Please try again.',
        communityNotificationLoading: 'Loading notifications…',
        communityNotificationLoadError: 'Notifications could not be loaded. Please try again.',
        communityNotificationPermissionTitle: 'Allow notifications?',
        communityNotificationPermissionDescription: 'Allow browser notifications so you don’t miss friend requests and friendship updates.',
        communityNotificationPermissionAllow: 'Allow notifications',
        communityNotificationPermissionClose: 'Close',
        communityNotificationPushSetupInProgress: 'Setting up notifications…',
        communityNotificationPushSetupWaiting: 'Still setting up notifications. Please wait…',
        communityNotificationEmptyTitle: 'You’re all caught up',
        communityNotificationEmptyDescription: 'New friend requests and friendship updates will appear here.',
        communityNotificationRetry: 'Retry',
        communityNotificationFriendRequest: '{name} sent you a friend request.',
        communityNotificationFriendAccepted: 'You and {name} are now friends.',
        communityNotificationAccepting: 'Accepting…',
        communityNotificationAcceptError: 'Could not accept this friend request. Please try again.',
        communityDislikeLongPressHint: 'Long-press interaction',
        communityDislikeHintDontShowAgain: "Don't show again",
        communityDislikeHintClose: 'Close',
        communityPostSave: 'Save',
        communityPostComment: 'Comment',
        communityPostShare: 'Share',
        communityPostViews: 'Views',
        communityPostLastEdited: 'Last edited',
        communityPostPublished: 'Published',
        communityPostActionError: 'This action could not be saved. Please try again.',
        communityPostCommentsHeading: 'Comments',
        communityPostNoComments: 'No comments yet. Start the conversation.',
        communityPostCommentPlaceholder: 'Write a comment…',
        communityPostCommentSubmit: 'Comment',
        communityPostCommentPosting: 'Posting…',
        communityPostCommentLoadError: 'Comments could not be loaded. Please try again.',
        communityPostCommentPublishError: 'Your comment could not be published. Please try again.',
        communityPostCommentRateLimit: 'You have posted several comments recently. Please try again later.',
        communityPostCommentTooLong: 'Please keep your comment to 2,000 characters or fewer.',
        communityPostRetryComments: 'Retry',
        communityPostShareCopied: 'Link copied.',
        communityPostShareError: 'The link could not be shared or copied.',
        communityMember: 'Community member'
    };

    function translate(key, replacements) {
        if (window.SiteI18n && typeof window.SiteI18n.translate === 'function') {
            const translated = window.SiteI18n.translate(key, replacements, 'community');
            if (!['communityNotificationPushSetupInProgress', 'communityNotificationPushSetupWaiting'].includes(key)
                || (translated && translated !== key)) return translated;
        }
        return String(fallbackText[key] || key).replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name) => {
            return replacements && Object.prototype.hasOwnProperty.call(replacements, name)
                ? String(replacements[name])
                : '';
        });
    }

    const dislikeHintPreferenceKey = 'community-dislike-long-press-hint-dismissed-v1';
    let dislikeHintCloseTimer = null;

    function syncDislikeHintTranslations() {
        if (!dislikeHintCard) return;
        if (dislikeHintMessage) dislikeHintMessage.textContent = translate('communityDislikeLongPressHint');
        if (dislikeHintDontShowAgain) dislikeHintDontShowAgain.textContent = translate('communityDislikeHintDontShowAgain');
        if (dislikeHintClose) dislikeHintClose.setAttribute('aria-label', translate('communityDislikeHintClose'));
    }

    function isDislikeHintSuppressed() {
        try {
            return window.localStorage?.getItem(dislikeHintPreferenceKey) === '1';
        } catch (_) {
            return false;
        }
    }

    function hideDislikeHint() {
        if (!dislikeHintCard) return;
        if (dislikeHintCloseTimer !== null) window.clearTimeout(dislikeHintCloseTimer);
        dislikeHintCloseTimer = null;
        dislikeHintCard.classList.remove('is-visible');
        dislikeHintCard.setAttribute('aria-hidden', 'true');
        dislikeHintCard.inert = true;
        dislikeHintCloseTimer = window.setTimeout(() => {
            if (!dislikeHintCard.classList.contains('is-visible')) dislikeHintCard.hidden = true;
            dislikeHintCloseTimer = null;
        }, 180);
    }

    function dismissDislikeHintOnOutsideInteraction(event) {
        if (!dislikeHintCard || dislikeHintCard.hidden || !dislikeHintCard.classList.contains('is-visible')) return;
        if (dislikeHintCard.contains(event.target)) return;
        hideDislikeHint();
    }

    function alignDislikeHintArrow(anchor, button) {
        if (!anchor || typeof anchor.getBoundingClientRect !== 'function'
            || !button || typeof button.getBoundingClientRect !== 'function'
            || typeof dislikeHintCard.style?.setProperty !== 'function') return;
        try {
            const anchorRect = anchor.getBoundingClientRect();
            const target = button.getBoundingClientRect();
            if (!Number.isFinite(anchorRect.left) || !Number.isFinite(target.right)
                || !Number.isFinite(target.top) || !Number.isFinite(target.height)) return;
            const gap = 8;
            const left = Math.max(0, target.right - anchorRect.left + gap);
            const viewportWidth = Math.max(
                Number(window.innerWidth) || 0,
                Number(document.documentElement?.clientWidth) || 0,
                target.right + 12
            );
            const width = Math.min(340, Math.max(1, viewportWidth - target.right - 12));
            if (width <= 0) return;
            const top = target.top + target.height / 2 - anchorRect.top;
            dislikeHintCard.style.setProperty('--community-dislike-hint-left', `${left}px`);
            dislikeHintCard.style.setProperty('--community-dislike-hint-width', `${width}px`);
            dislikeHintCard.style.setProperty('--community-dislike-hint-top', `${top}px`);
        } catch (_) {}
    }

    function showDislikeHint(footer, button) {
        if (!dislikeHintCard || isDislikeHintSuppressed()) return;
        if (footer && typeof footer.append === 'function') footer.append(dislikeHintCard);
        if (dislikeHintCloseTimer !== null) window.clearTimeout(dislikeHintCloseTimer);
        dislikeHintCloseTimer = null;
        syncDislikeHintTranslations();
        dislikeHintCard.hidden = false;
        dislikeHintCard.inert = false;
        dislikeHintCard.setAttribute('aria-hidden', 'false');
        alignDislikeHintArrow(footer, button);
        const reveal = () => {
            if (!dislikeHintCard.hidden && !dislikeHintCard.inert) dislikeHintCard.classList.add('is-visible');
        };
        if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(reveal);
        else reveal();
    }

    function initializeDislikeHint() {
        if (!dislikeHintCard) return;
        syncDislikeHintTranslations();
        document.addEventListener('pointerdown', dismissDislikeHintOnOutsideInteraction, true);
        document.addEventListener('focusin', dismissDislikeHintOnOutsideInteraction, true);
        window.addEventListener('blur', () => {
            if (!dislikeHintCard.hidden && dislikeHintCard.classList.contains('is-visible')) hideDislikeHint();
        });
        dislikeHintClose?.addEventListener('click', hideDislikeHint);
        dislikeHintDontShowAgain?.addEventListener('click', () => {
            try { window.localStorage?.setItem(dislikeHintPreferenceKey, '1'); } catch (_) { /* Keep the dismissal for this page even when storage is unavailable. */ }
            hideDislikeHint();
        });
    }

    function syncFriendRequestToastTranslations() {
        if (friendRequestToastMessage) friendRequestToastMessage.textContent = translate('communityFriendRequestToast');
        friendRequestToastUndo?.setAttribute('aria-label', translate('communityFriendRequestUndo'));
        friendRequestToastClose?.setAttribute('aria-label', translate('communityFriendRequestToastClose'));
    }

    function friendRequestToastInteractionActive(schedule) {
        return Boolean(schedule && (schedule.mouseHovering || schedule.touching || schedule.textSelected));
    }

    function setFriendRequestToastInlineStyle(property, value, cssProperty = property) {
        if (!friendRequestToast?.style) return;
        if (value === null) {
            if (typeof friendRequestToast.style.removeProperty === 'function') friendRequestToast.style.removeProperty(cssProperty);
            else delete friendRequestToast.style[property];
            return;
        }
        if (cssProperty.startsWith('--') && typeof friendRequestToast.style.setProperty === 'function') {
            friendRequestToast.style.setProperty(cssProperty, value);
        } else friendRequestToast.style[property] = value;
    }

    function clearFriendRequestToastProgressReset(schedule) {
        if (schedule?.resetTimer !== null && schedule?.resetTimer !== undefined) window.clearTimeout(schedule.resetTimer);
        if (schedule) schedule.resetTimer = null;
        setFriendRequestToastInlineStyle('backgroundSize', null, 'background-size');
        setFriendRequestToastInlineStyle('animation', null);
    }

    function finishFriendRequestToastEntry() {
        const animation = friendRequestToastEntryAnimation;
        friendRequestToastEntryAnimation = null;
        if (animation) animation.cancel?.();
        friendRequestToast.classList.remove('is-entering');
    }

    function toastHasSelectedText() {
        const selection = window.getSelection?.();
        if (!selection || selection.isCollapsed) return false;
        for (let index = 0; index < selection.rangeCount; index += 1) {
            try {
                if (selection.getRangeAt(index).intersectsNode(friendRequestToast)) return true;
            } catch (_) {}
        }
        return false;
    }

    function completeScheduledFriendRequest(schedule) {
        if (pendingFriendRequestSchedule !== schedule) return;
        schedule.timer = null;
        pendingFriendRequestSchedule = null;
        clearFriendRequestToastProgressReset(schedule);
        finishFriendRequestToastEntry();
        hideFriendRequestToast();
        syncFriendRequestActionsForUser(schedule.key);
        syncAllFriendRequestActions();
        void submitFriendRequest(schedule.post, schedule.menuToggle);
    }

    function startFriendRequestSendTimer(schedule) {
        if (!schedule || pendingFriendRequestSchedule !== schedule) return;
        if (schedule.timer !== null) window.clearTimeout(schedule.timer);
        schedule.timer = window.setTimeout(() => completeScheduledFriendRequest(schedule), friendRequestToastDelayMs);
    }

    function finishFriendRequestToastProgressReset(schedule) {
        clearFriendRequestToastProgressReset(schedule);
        if (pendingFriendRequestSchedule !== schedule || !friendRequestToast.classList.contains('is-visible')
            || friendRequestToastInteractionActive(schedule) || friendRequestToast.classList.contains('is-swipe-dismissing')) return;
        friendRequestToast.classList.remove('is-paused');
        startFriendRequestSendTimer(schedule);
    }

    function pauseAndResetFriendRequestToastCountdown(schedule) {
        if (pendingFriendRequestSchedule !== schedule) return;
        if (schedule.timer !== null) window.clearTimeout(schedule.timer);
        schedule.timer = null;
        if (!friendRequestToast.classList.contains('is-visible')) return;

        const computed = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(friendRequestToast) : null;
        const progressWidth = String(computed?.backgroundSize || friendRequestToast.style.backgroundSize || '0% 100%').split(/\s+/)[0];
        const progressValue = Number.parseFloat(progressWidth);
        const progressPercent = progressWidth.endsWith('%')
            ? progressValue
            : ((friendRequestToast.clientWidth || friendRequestToast.offsetWidth)
                ? progressValue / (friendRequestToast.clientWidth || friendRequestToast.offsetWidth) * 100
                : 0);
        const currentProgressPercent = Math.min(100, Math.max(0, Number.isFinite(progressPercent) ? progressPercent : 0));
        friendRequestToast.classList.add('is-paused');
        if (schedule.resetTimer !== null) window.clearTimeout(schedule.resetTimer);
        schedule.resetTimer = null;
        setFriendRequestToastInlineStyle('animation', 'none');
        setFriendRequestToastInlineStyle('backgroundSize', `${currentProgressPercent}% 100%`, 'background-size');
        void friendRequestToast.offsetWidth;
        setFriendRequestToastInlineStyle('backgroundSize', '0% 100%', 'background-size');
        schedule.resetTimer = window.setTimeout(() => finishFriendRequestToastProgressReset(schedule), friendRequestToastResetMs);
    }

    function resumeFriendRequestToastCountdown(schedule) {
        if (pendingFriendRequestSchedule !== schedule || !friendRequestToast.classList.contains('is-visible')
            || friendRequestToastInteractionActive(schedule) || friendRequestToast.classList.contains('is-swipe-dismissing')
            || schedule.resetTimer !== null) return;
        clearFriendRequestToastProgressReset(schedule);
        friendRequestToast.classList.remove('is-paused');
        startFriendRequestSendTimer(schedule);
    }

    function setFriendRequestToastInteraction(schedule, kind, active) {
        const wasActive = friendRequestToastInteractionActive(schedule);
        if (kind === 'mouse') schedule.mouseHovering = active;
        if (kind === 'touch') schedule.touching = active;
        if (kind === 'selection') schedule.textSelected = active;
        const isActive = friendRequestToastInteractionActive(schedule);
        if (pendingFriendRequestSchedule !== schedule || !friendRequestToast.classList.contains('is-visible') || wasActive === isActive) return;
        if (isActive) pauseAndResetFriendRequestToastCountdown(schedule);
        else resumeFriendRequestToastCountdown(schedule);
    }

    function continueFriendRequestAfterToastDismissal(schedule) {
        if (pendingFriendRequestSchedule !== schedule) return;
        const needsRestart = schedule.timer === null;
        schedule.mouseHovering = false;
        schedule.touching = false;
        schedule.textSelected = false;
        clearFriendRequestToastProgressReset(schedule);
        friendRequestToast.classList.remove('is-paused', 'is-swiping');
        setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
        if (needsRestart) startFriendRequestSendTimer(schedule);
    }

    function hideFriendRequestToast(immediate = false) {
        if (!friendRequestToast) return;
        if (friendRequestToastHideTimer !== null) window.clearTimeout(friendRequestToastHideTimer);
        friendRequestToastHideTimer = null;
        finishFriendRequestToastEntry();
        friendRequestToast.classList.remove('is-visible', 'is-paused', 'is-swiping', 'is-swipe-dismissing');
        friendRequestToast.inert = true;
        friendRequestToast.setAttribute('aria-hidden', 'true');
        setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
        setFriendRequestToastInlineStyle('backgroundSize', null, 'background-size');
        setFriendRequestToastInlineStyle('animation', null);
        const finish = () => {
            if (!friendRequestToast.classList.contains('is-visible')) friendRequestToast.hidden = true;
            friendRequestToastHideTimer = null;
        };
        if (immediate) finish();
        else friendRequestToastHideTimer = window.setTimeout(finish, 180);
    }

    function animateFriendRequestToastEntry() {
        const canAnimate = typeof friendRequestToast.animate === 'function'
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!canAnimate) {
            friendRequestToast.classList.add('is-visible');
            return;
        }
        friendRequestToast.classList.add('is-entering');
        void friendRequestToast.offsetWidth;
        friendRequestToast.classList.add('is-visible');
        const animation = friendRequestToast.animate([
            { opacity: 0, transform: 'translateX(calc(100% + 32px))' },
            { opacity: 1, transform: 'translateX(0)' }
        ], { duration: 320, easing: 'cubic-bezier(.22, .75, .25, 1)', fill: 'both' });
        friendRequestToastEntryAnimation = animation;
        animation.onfinish = () => {
            if (friendRequestToastEntryAnimation === animation) finishFriendRequestToastEntry();
        };
    }

    function showFriendRequestToast() {
        if (!friendRequestToast) return;
        if (friendRequestToastHideTimer !== null) window.clearTimeout(friendRequestToastHideTimer);
        friendRequestToastHideTimer = null;
        finishFriendRequestToastEntry();
        setFriendRequestToastInlineStyle('backgroundSize', null, 'background-size');
        setFriendRequestToastInlineStyle('animation', null);
        setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
        friendRequestToast.classList.remove('is-visible', 'is-paused', 'is-swiping', 'is-swipe-dismissing');
        syncFriendRequestToastTranslations();
        friendRequestToast.hidden = false;
        friendRequestToast.inert = false;
        friendRequestToast.setAttribute('aria-hidden', 'false');
        animateFriendRequestToastEntry();
    }

    function syncAllFriendRequestActions() {
        for (const button of document.querySelectorAll('.community-home-post-add-friend')) {
            button.communitySyncFriendRequestAction?.();
        }
    }

    function cancelScheduledFriendRequest() {
        const schedule = pendingFriendRequestSchedule;
        if (!schedule) return;
        if (schedule.timer !== null) window.clearTimeout(schedule.timer);
        if (schedule.resetTimer !== null) window.clearTimeout(schedule.resetTimer);
        schedule.timer = null;
        schedule.resetTimer = null;
        pendingFriendRequestSchedule = null;
        schedule.mouseHovering = false;
        schedule.touching = false;
        schedule.textSelected = false;
        hideFriendRequestToast();
        syncFriendRequestActionsForUser(schedule.key);
        syncAllFriendRequestActions();
    }

    function closeFriendRequestToast() {
        continueFriendRequestAfterToastDismissal(pendingFriendRequestSchedule);
        hideFriendRequestToast();
    }

    function initializeFriendRequestToast() {
        if (!friendRequestToast) return;
        syncFriendRequestToastTranslations();
        friendRequestToastClose?.addEventListener('click', closeFriendRequestToast);
        friendRequestToastUndo?.addEventListener('click', cancelScheduledFriendRequest);
        friendRequestToast.addEventListener('pointerenter', event => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule && event.pointerType !== 'touch') setFriendRequestToastInteraction(schedule, 'mouse', true);
        });
        friendRequestToast.addEventListener('pointerleave', event => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule && event.pointerType !== 'touch') setFriendRequestToastInteraction(schedule, 'mouse', false);
        });
        friendRequestToast.addEventListener('pointerdown', event => {
            const schedule = pendingFriendRequestSchedule;
            if (!schedule || event.pointerType !== 'touch' || !friendRequestToast.classList.contains('is-visible')) return;
            finishFriendRequestToastEntry();
            schedule.touchStartX = event.clientX;
            schedule.touchStartY = event.clientY;
            schedule.touchPointerId = event.pointerId;
            friendRequestToastSwipeGesture = { schedule, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, swiping: false };
            try { event.target.setPointerCapture(event.pointerId); } catch (_) {}
            setFriendRequestToastInteraction(schedule, 'touch', true);
        });
        friendRequestToast.addEventListener('select', () => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule) setFriendRequestToastInteraction(schedule, 'selection', toastHasSelectedText());
        });
        friendRequestToast.addEventListener('keyup', () => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule) setFriendRequestToastInteraction(schedule, 'selection', toastHasSelectedText());
        });
        friendRequestToast.addEventListener('focusin', () => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule) setFriendRequestToastInteraction(schedule, 'selection', toastHasSelectedText());
        });
        friendRequestToast.addEventListener('focusout', () => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule) setFriendRequestToastInteraction(schedule, 'selection', toastHasSelectedText());
        });
        document.addEventListener('pointermove', event => {
            const gesture = friendRequestToastSwipeGesture;
            if (!gesture || gesture.pointerId !== event.pointerId) return;
            const deltaX = event.clientX - gesture.startX;
            const deltaY = event.clientY - gesture.startY;
            if (deltaX > 8 && deltaX > Math.abs(deltaY) * 1.1) {
                gesture.swiping = true;
                friendRequestToast.classList.add('is-swiping');
                setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', `${deltaX}px`, '--friend-request-toast-drag-x');
            } else {
                gesture.swiping = false;
                friendRequestToast.classList.remove('is-swiping');
                setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
            }
        });
        document.addEventListener('pointerup', event => {
            const gesture = friendRequestToastSwipeGesture;
            if (!gesture || gesture.pointerId !== event.pointerId) return;
            const { schedule } = gesture;
            const deltaX = event.clientX - gesture.startX;
            const deltaY = event.clientY - gesture.startY;
            const dismissBySwipe = gesture.swiping
                && deltaX >= Math.max(72, (friendRequestToast.offsetWidth || 0) * .25)
                && deltaX > Math.abs(deltaY) * 1.15;
            friendRequestToastSwipeGesture = null;
            schedule.touchStartX = null;
            schedule.touchStartY = null;
            schedule.touchPointerId = null;
            if (dismissBySwipe && pendingFriendRequestSchedule === schedule) {
                continueFriendRequestAfterToastDismissal(schedule);
                friendRequestToast.classList.remove('is-visible', 'is-paused', 'is-swiping');
                friendRequestToast.classList.add('is-swipe-dismissing');
                friendRequestToast.inert = true;
                friendRequestToast.setAttribute('aria-hidden', 'true');
                setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
                if (friendRequestToastHideTimer !== null) window.clearTimeout(friendRequestToastHideTimer);
                friendRequestToastHideTimer = window.setTimeout(() => {
                    friendRequestToast.classList.remove('is-swipe-dismissing');
                    friendRequestToast.hidden = true;
                    friendRequestToastHideTimer = null;
                }, 360);
            } else {
                friendRequestToast.classList.remove('is-swiping');
                setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
                setFriendRequestToastInteraction(schedule, 'touch', false);
            }
        });
        document.addEventListener('pointercancel', event => {
            const gesture = friendRequestToastSwipeGesture;
            if (!gesture || gesture.pointerId !== event.pointerId) return;
            friendRequestToastSwipeGesture = null;
            gesture.schedule.touchStartX = null;
            gesture.schedule.touchStartY = null;
            gesture.schedule.touchPointerId = null;
            friendRequestToast.classList.remove('is-swiping');
            setFriendRequestToastInlineStyle('--friend-request-toast-drag-x', null, '--friend-request-toast-drag-x');
            setFriendRequestToastInteraction(gesture.schedule, 'touch', false);
        });
        document.addEventListener('selectionchange', () => {
            const schedule = pendingFriendRequestSchedule;
            if (schedule) setFriendRequestToastInteraction(schedule, 'selection', toastHasSelectedText());
        });
        window.addEventListener('site:languagechange', syncFriendRequestToastTranslations);
    }

    if (initialDetailPostId) {
        document.documentElement.classList.add('community-post-detail-mode');
        postDetailView.hidden = false;
        postDetailView.setAttribute('aria-busy', 'true');
        postDetailStatus.hidden = false;
        postDetailStatus.textContent = translate('communityLoadingPosts');
    }

    function setPostStatus(key) {
        postStatusKey = key || null;
        if (!postStatus) return;
        postStatus.hidden = !postStatusKey;
        if (postStatusMessage) postStatusMessage.textContent = postStatusKey ? translate(postStatusKey) : '';
        if (postRegistrationLink) postRegistrationLink.hidden = postStatusKey !== 'communityRegistrationRequired';
    }

    function setDialogStatus(key) {
        dialogStatusKey = key || null;
        if (!dialogStatus) return;
        dialogStatus.hidden = !dialogStatusKey;
        dialogStatus.textContent = dialogStatusKey ? translate(dialogStatusKey) : '';
    }

    function setPostsStatus(key) {
        postsStatusKey = key || null;
        if (!postsStatus) return;
        postsStatus.hidden = !postsStatusKey;
        if (postsStatusMessage) postsStatusMessage.textContent = postsStatusKey ? translate(postsStatusKey) : '';
        if (postsRegistrationLink) postsRegistrationLink.hidden = postsStatusKey !== 'communityRegistrationRequired';
    }

    function openComposer() {
        if (registrationRequired || isPosting || composerModal.classList.contains('open')) return;
        composerReturnFocus = document.activeElement;
        composerScrollLockState = {
            documentOverflow: document.documentElement.style.overflow,
            bodyOverflow: document.body.style.overflow,
            mainContentOverflowY: mainContent ? mainContent.style.overflowY : '',
            mainContentOverscrollBehaviorY: mainContent ? mainContent.style.overscrollBehaviorY : '',
            windowScrollX: window.scrollX || 0,
            windowScrollY: window.scrollY || 0,
            mainContentScrollTop: mainContent ? mainContent.scrollTop : null
        };
        setPostStatus(null);
        setDialogStatus(null);
        backdropPressStartedInInputMode = false;
        composerModal.classList.add('open');
        composerModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('community-post-dialog-open');
        composeTrigger.setAttribute('aria-expanded', 'true');
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        if (mainContent) {
            mainContent.style.overflowY = 'hidden';
            mainContent.style.overscrollBehaviorY = 'none';
        }
        textarea.focus({ preventScroll: true });
    }

    function closeComposer(restoreFocus = true) {
        if (!composerModal.classList.contains('open')) return;
        composerModal.classList.remove('open');
        composerModal.setAttribute('aria-hidden', 'true');
        document.documentElement.classList.remove('community-post-dialog-open');
        backdropPressStartedInInputMode = false;
        composeTrigger.setAttribute('aria-expanded', 'false');
        const scrollLockState = composerScrollLockState;
        composerScrollLockState = null;
        if (scrollLockState) {
            document.documentElement.style.overflow = scrollLockState.documentOverflow;
            document.body.style.overflow = scrollLockState.bodyOverflow;
            if (mainContent) {
                mainContent.style.overflowY = scrollLockState.mainContentOverflowY;
                mainContent.style.overscrollBehaviorY = scrollLockState.mainContentOverscrollBehaviorY;
                if (scrollLockState.mainContentScrollTop !== null) {
                    mainContent.scrollTop = scrollLockState.mainContentScrollTop;
                }
            }
            window.scrollTo(scrollLockState.windowScrollX, scrollLockState.windowScrollY);
        }
        if (restoreFocus && composerReturnFocus && composerReturnFocus.isConnected) {
            composerReturnFocus.focus({ preventScroll: true });
        }
        composerReturnFocus = null;
    }

    function handleComposerKeydown(event) {
        if (!composerModal.classList.contains('open') || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeComposer();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...composerModal.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (first && event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (first && !event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    function setVisibilityConfirmationStatus(key) {
        visibilityConfirmationStatusKey = key || null;
        if (!visibilityConfirmationStatus) return;
        visibilityConfirmationStatus.hidden = !visibilityConfirmationStatusKey;
        visibilityConfirmationStatus.textContent = visibilityConfirmationStatusKey ? translate(visibilityConfirmationStatusKey) : '';
    }

    function openVisibilityConfirmation(post, nextIsHidden, syncVisibilityAction, returnFocus) {
        if (composerModal.classList.contains('open') || visibilityConfirmationModal.classList.contains('open') || deleteConfirmationModal.classList.contains('open')) return;
        pendingVisibilityConfirmation = { post, nextIsHidden, syncVisibilityAction };
        const headingKey = nextIsHidden ? 'communityHideConfirmHeading' : 'communityUnhideConfirmHeading';
        const descriptionKey = nextIsHidden ? 'communityHideConfirmDescription' : 'communityUnhideConfirmDescription';
        const submitKey = nextIsHidden ? 'communityHidePost' : 'communityUnhidePost';
        visibilityConfirmationHeading.dataset.i18n = headingKey;
        visibilityConfirmationHeading.textContent = translate(headingKey);
        visibilityConfirmationDescription.dataset.i18n = descriptionKey;
        visibilityConfirmationDescription.textContent = translate(descriptionKey);
        visibilityConfirmationSubmitButton.dataset.i18n = submitKey;
        visibilityConfirmationSubmitButton.textContent = translate(submitKey);
        visibilityConfirmationReturnFocus = returnFocus || document.activeElement;
        visibilityConfirmationScrollLockState = {
            documentOverflow: document.documentElement.style.overflow,
            bodyOverflow: document.body.style.overflow,
            mainContentOverflowY: mainContent ? mainContent.style.overflowY : '',
            mainContentOverscrollBehaviorY: mainContent ? mainContent.style.overscrollBehaviorY : '',
            windowScrollX: window.scrollX || 0,
            windowScrollY: window.scrollY || 0,
            mainContentScrollTop: mainContent ? mainContent.scrollTop : null
        };
        setVisibilityConfirmationStatus(null);
        visibilityConfirmationModal.classList.add('open');
        visibilityConfirmationModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('community-post-dialog-open');
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        if (mainContent) {
            mainContent.style.overflowY = 'hidden';
            mainContent.style.overscrollBehaviorY = 'none';
        }
        visibilityConfirmationSubmitButton.focus({ preventScroll: true });
    }

    function closeVisibilityConfirmation(restoreFocus = true) {
        if (!visibilityConfirmationModal.classList.contains('open')) return;
        visibilityConfirmationModal.classList.remove('open');
        visibilityConfirmationModal.setAttribute('aria-hidden', 'true');
        if (!composerModal.classList.contains('open') && !deleteConfirmationModal.classList.contains('open')) document.documentElement.classList.remove('community-post-dialog-open');
        const scrollLockState = visibilityConfirmationScrollLockState;
        visibilityConfirmationScrollLockState = null;
        if (scrollLockState) {
            document.documentElement.style.overflow = scrollLockState.documentOverflow;
            document.body.style.overflow = scrollLockState.bodyOverflow;
            if (mainContent) {
                mainContent.style.overflowY = scrollLockState.mainContentOverflowY;
                mainContent.style.overscrollBehaviorY = scrollLockState.mainContentOverscrollBehaviorY;
                if (scrollLockState.mainContentScrollTop !== null) mainContent.scrollTop = scrollLockState.mainContentScrollTop;
            }
            window.scrollTo(scrollLockState.windowScrollX, scrollLockState.windowScrollY);
        }
        if (restoreFocus && visibilityConfirmationReturnFocus && visibilityConfirmationReturnFocus.isConnected) {
            visibilityConfirmationReturnFocus.focus({ preventScroll: true });
        }
        visibilityConfirmationReturnFocus = null;
        pendingVisibilityConfirmation = null;
        setVisibilityConfirmationStatus(null);
    }

    function handleVisibilityConfirmationKeydown(event) {
        if (!visibilityConfirmationModal.classList.contains('open') || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            if (!isChangingVisibility) closeVisibilityConfirmation();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...visibilityConfirmationModal.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (first && event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (first && !event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    async function confirmVisibilityChange() {
        if (!pendingVisibilityConfirmation || isChangingVisibility) return;
        isChangingVisibility = true;
        visibilityConfirmationCloseButton.disabled = true;
        visibilityConfirmationCancelButton.disabled = true;
        setVisibilityConfirmationStatus(null);
        const { post, nextIsHidden, syncVisibilityAction } = pendingVisibilityConfirmation;
        const updated = await setPostVisibility(post, nextIsHidden, visibilityConfirmationSubmitButton, syncVisibilityAction);
        isChangingVisibility = false;
        visibilityConfirmationCloseButton.disabled = false;
        visibilityConfirmationCancelButton.disabled = false;
        if (updated) closeVisibilityConfirmation();
    }

    function setDeleteConfirmationStatus(key) {
        deleteConfirmationStatusKey = key || null;
        if (!deleteConfirmationStatus) return;
        deleteConfirmationStatus.hidden = !deleteConfirmationStatusKey;
        deleteConfirmationStatus.textContent = deleteConfirmationStatusKey ? translate(deleteConfirmationStatusKey) : '';
    }

    function openDeleteConfirmation(post, returnFocus) {
        if (composerModal.classList.contains('open') || visibilityConfirmationModal.classList.contains('open') || deleteConfirmationModal.classList.contains('open')) return;
        pendingDeleteConfirmation = post;
        deleteConfirmationReturnFocus = returnFocus || document.activeElement;
        deleteConfirmationScrollLockState = {
            documentOverflow: document.documentElement.style.overflow,
            bodyOverflow: document.body.style.overflow,
            mainContentOverflowY: mainContent ? mainContent.style.overflowY : '',
            mainContentOverscrollBehaviorY: mainContent ? mainContent.style.overscrollBehaviorY : '',
            windowScrollX: window.scrollX || 0,
            windowScrollY: window.scrollY || 0,
            mainContentScrollTop: mainContent ? mainContent.scrollTop : null
        };
        setDeleteConfirmationStatus(null);
        deleteConfirmationModal.classList.add('open');
        deleteConfirmationModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('community-post-dialog-open');
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        if (mainContent) {
            mainContent.style.overflowY = 'hidden';
            mainContent.style.overscrollBehaviorY = 'none';
        }
        deleteConfirmationSubmitButton.focus({ preventScroll: true });
    }

    function closeDeleteConfirmation(restoreFocus = true) {
        if (!deleteConfirmationModal.classList.contains('open')) return;
        deleteConfirmationModal.classList.remove('open');
        deleteConfirmationModal.setAttribute('aria-hidden', 'true');
        if (!composerModal.classList.contains('open') && !visibilityConfirmationModal.classList.contains('open')) {
            document.documentElement.classList.remove('community-post-dialog-open');
        }
        const scrollLockState = deleteConfirmationScrollLockState;
        deleteConfirmationScrollLockState = null;
        if (scrollLockState) {
            document.documentElement.style.overflow = scrollLockState.documentOverflow;
            document.body.style.overflow = scrollLockState.bodyOverflow;
            if (mainContent) {
                mainContent.style.overflowY = scrollLockState.mainContentOverflowY;
                mainContent.style.overscrollBehaviorY = scrollLockState.mainContentOverscrollBehaviorY;
                if (scrollLockState.mainContentScrollTop !== null) mainContent.scrollTop = scrollLockState.mainContentScrollTop;
            }
            window.scrollTo(scrollLockState.windowScrollX, scrollLockState.windowScrollY);
        }
        if (restoreFocus) {
            const target = deleteConfirmationReturnFocus && deleteConfirmationReturnFocus.isConnected
                ? deleteConfirmationReturnFocus
                : composeTrigger;
            target?.focus({ preventScroll: true });
        }
        deleteConfirmationReturnFocus = null;
        pendingDeleteConfirmation = null;
        setDeleteConfirmationStatus(null);
    }

    function handleDeleteConfirmationKeydown(event) {
        if (!deleteConfirmationModal.classList.contains('open') || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            if (!isDeletingPost) closeDeleteConfirmation();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...deleteConfirmationModal.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (first && event.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (first && !event.shiftKey && (document.activeElement === last || !focusable.includes(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    async function confirmDeletePost() {
        if (!pendingDeleteConfirmation || isDeletingPost) return;
        isDeletingPost = true;
        deleteConfirmationCloseButton.disabled = true;
        deleteConfirmationCancelButton.disabled = true;
        deleteConfirmationSubmitButton.disabled = true;
        deleteConfirmationSubmitButton.setAttribute('aria-busy', 'true');
        setDeleteConfirmationStatus(null);
        let deleted = false;
        try {
            deleted = await deletePost(pendingDeleteConfirmation);
        } finally {
            isDeletingPost = false;
            deleteConfirmationCloseButton.disabled = false;
            deleteConfirmationCancelButton.disabled = false;
            deleteConfirmationSubmitButton.disabled = false;
            deleteConfirmationSubmitButton.removeAttribute('aria-busy');
        }
        if (deleted) closeDeleteConfirmation();
    }

    function characterCount(value) {
        return Array.from(value).length;
    }

    function updateComposer() {
        const count = characterCount(textarea.value);
        submitButton.textContent = translate('communityPostAction');
        submitButton.classList.toggle('is-posting', isPosting);
        textarea.disabled = registrationRequired;
        composeTrigger.disabled = registrationRequired;
        submitButton.disabled = registrationRequired || isPosting || !textarea.value.trim() || count > maxCharacters;
        textarea.setAttribute('aria-invalid', String(count > maxCharacters));
        if (count > maxCharacters && !isPosting) {
            setPostStatus('communityPostTooLong');
            setDialogStatus('communityPostTooLong');
        } else if (postStatusKey === 'communityPostTooLong') {
            setPostStatus(null);
            setDialogStatus(null);
        }
    }

    function safeAvatarUrl(value) {
        if (typeof value !== 'string' || !value.trim()) return null;
        try {
            const url = new URL(value, window.location.origin);
            if (url.protocol === 'https:' || (url.origin === window.location.origin && url.protocol === 'http:')) return url.href;
        } catch (_) {}
        return null;
    }

    function sameAvatarResource(first, second) {
        const firstUrl = safeAvatarUrl(first);
        const secondUrl = safeAvatarUrl(second);
        if (!firstUrl || !secondUrl) return false;
        if (firstUrl === secondUrl) return true;
        const a = new URL(firstUrl);
        const b = new URL(secondUrl);
        const isSigned = url => Array.from(url.searchParams.keys()).some(key => key.toLowerCase() === 'x-amz-signature');
        return a.origin === b.origin && a.pathname === b.pathname && isSigned(a) && isSigned(b);
    }

    function setAvatar(element, author, avatarUrl, options = {}) {
        const label = typeof author === 'string' ? author.trim() : '';
        const firstCharacter = Array.from(label)[0] || '•';
        const source = safeAvatarUrl(avatarUrl);
        const currentImage = options.preserveExisting ? element.querySelector('img') : null;
        const request = {};
        element.communityAvatarRequest = request;
        element.communityAvatarPending = null;
        if (currentImage && sameAvatarResource(currentImage.currentSrc || currentImage.src, source)) return;
        if (!currentImage && !(options.preserveInitial && element.textContent.trim())) element.textContent = firstCharacter.toLocaleUpperCase();
        if (!source) return;

        element.communityAvatarPending = source;
        const image = document.createElement('img');
        image.alt = '';
        image.setAttribute('aria-hidden', 'true');
        image.loading = 'eager';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('error', () => {
            if (element.communityAvatarRequest !== request) return;
            element.communityAvatarPending = null;
            if (element.classList.contains('community-profile-avatar')) {
                (element.communityAvatarFailedSources ||= new Set()).add(source);
            }
            if (image.parentElement === element) {
                image.remove();
                element.textContent = firstCharacter.toLocaleUpperCase();
            }
            if (element.classList.contains('community-profile-avatar')) {
                syncProfilePostAvatars(element);
                ensureProfileAvatarFromPosts(element);
            }
        }, { once: true });
        image.addEventListener('load', () => {
            if (element.communityAvatarRequest !== request) return;
            element.communityAvatarPending = null;
            if (image.parentElement !== element) {
                element.replaceChildren(image);
                if (element.classList.contains('community-profile-avatar')) syncProfilePostAvatars(element);
            }
        }, { once: true });
        image.src = source;
    }

    function copyProfileAvatar(element, profileAvatar, author) {
        const sourceImage = profileAvatar.querySelector('img');
        const currentImage = element.querySelector('img');
        if (sourceImage) {
            if (currentImage && currentImage.communityProfileAvatarSource === sourceImage) return;
            element.communityAvatarRequest = {};
            // Cloning the displayed image reuses its loaded resource. Insert it
            // immediately rather than displaying an initial until another load.
            const image = sourceImage.cloneNode(false);
            image.communityProfileAvatarSource = sourceImage;
            image.addEventListener('error', () => {
                if (image.parentElement === element) {
                    const initial = Array.from(String(author || '').trim())[0] || '•';
                    element.textContent = initial.toLocaleUpperCase();
                }
            }, { once: true });
            element.replaceChildren(image);
        } else {
            const initial = Array.from(String(author || '').trim())[0] || '•';
            const label = initial.toLocaleUpperCase();
            if (currentImage || element.textContent !== label) {
                element.communityAvatarRequest = {};
                element.textContent = label;
            }
        }
    }

    function ensureProfileAvatarFromPosts(profileAvatar) {
        if (!profileAvatar || mainContent.querySelector('.community-profile-avatar') !== profileAvatar
            || profileAvatar.communityAvatarCleared || profileAvatar.querySelector('img') || profileAvatar.communityAvatarPending) return;
        const post = profilePosts.find(item => {
            const source = safeAvatarUrl(item.avatarUrl);
            return source && !profileAvatar.communityAvatarFailedSources?.has(source);
        });
        if (post) setAvatar(profileAvatar, profilePostsUsername, post.avatarUrl, { preserveInitial: true });
    }

    function syncProfilePostAvatars(profileAvatar) {
        if (!mainContent || mainContent.querySelector('.community-profile-avatar') !== profileAvatar) return;
        const list = mainContent.querySelector('.community-profile-posts');
        if (!list) return;
        for (const card of list.querySelectorAll('.community-home-post')) {
            const avatar = card.querySelector('.community-home-avatar');
            const author = card.querySelector('.community-home-post-author');
            if (avatar) copyProfileAvatar(avatar, profileAvatar, author && author.textContent);
        }
    }

    function renderViewer() {
        if (currentViewer && typeof currentViewer.username === 'string') {
            const handle = typeof currentViewer.handle === 'string' && currentViewer.handle.trim()
                ? currentViewer.handle.trim().replace(/^@+/, '')
                : currentViewer.username.trim().replace(/^@+/, '');
            const nickname = typeof currentViewer.nickname === 'string' ? currentViewer.nickname.trim() : '';
            const displayName = nickname || handle || translate('communitySidebarMe');
            if (sidebarProfileName) {
                if (nickname || handle) sidebarProfileName.removeAttribute('data-i18n');
                else sidebarProfileName.setAttribute('data-i18n', 'communitySidebarMe');
                sidebarProfileName.textContent = displayName;
            }
            if (sidebarProfileAvatar) setAvatar(sidebarProfileAvatar, displayName, currentViewer.avatarUrl,
                { preserveExisting: Boolean(currentViewer.avatarUrl) });
        }
        if (profileViewActive || suspendedProfileView) {
            viewerRenderPending = true;
            return;
        }
        viewerRenderPending = false;
        if (!viewerAvatar || !currentViewer || typeof currentViewer.username !== 'string') return;
        const handle = typeof currentViewer.handle === 'string' && currentViewer.handle.trim()
            ? currentViewer.handle.trim().replace(/^@+/, '')
            : currentViewer.username.trim().replace(/^@+/, '');
        if (!handle) return;
        viewerAvatar.href = `/community/profile/@${encodeURIComponent(handle)}`;
        viewerAvatar.setAttribute('aria-label', `${handle} profile`);
        setAvatar(viewerAvatar, handle, currentViewer.avatarUrl, { preserveExisting: Boolean(currentViewer.avatarUrl) });
    }

    function identityKey(value) {
        return typeof value === 'string' ? value.trim().replace(/^@+/, '').normalize('NFKC').toLocaleLowerCase() : '';
    }

    function sameIdentity(first, second) {
        if (!first || !second) return false;
        const firstUsername = identityKey(first.username);
        const secondUsername = identityKey(second.username);
        // A conflicting account username must never match merely by handle.
        if (firstUsername && secondUsername) return firstUsername === secondUsername;
        const firstHandle = identityKey(first.handle);
        return Boolean(firstHandle && firstHandle === identityKey(second.handle));
    }

    function applyOwnProfileToAuthor(author) {
        if (!author) return author;
        if (clearedProfileAvatars.some(profile => sameIdentity(author, profile))) author.avatarUrl = null;
        if (ownProfileSnapshot && sameIdentity(author, ownProfileSnapshot)) {
            author.author = (typeof ownProfileSnapshot.nickname === 'string' && ownProfileSnapshot.nickname.trim())
                || ownProfileSnapshot.handle;
            author.avatarUrl = ownProfileSnapshot.avatarUrl;
        }
        return author;
    }

    function rememberProfileAvatar(data, requestedHandle, source) {
        const profile = { username: data.username, handle: data.handle || requestedHandle };
        for (let index = clearedProfileAvatars.length - 1; index >= 0; index -= 1) {
            if (sameIdentity(clearedProfileAvatars[index], profile)) clearedProfileAvatars.splice(index, 1);
        }
        if (source) return;
        clearedProfileAvatars.push(profile);
        for (const post of [...posts, ...profilePosts, detailOnlyPost, ...locallyPublishedPosts.values()]) {
            if (sameIdentity(post, profile)) post.avatarUrl = null;
        }
        for (const state of interactionStates.values()) {
            for (const comment of state.comments) if (sameIdentity(comment, profile)) comment.avatarUrl = null;
        }
        for (const card of renderedElements('.community-home-post')) {
            if (!sameIdentity(card.communityPost, profile)) continue;
            const link = card.querySelector('.community-home-post-avatar-link');
            if (link?.communityProfileSeed) link.communityProfileSeed.avatarUrl = null;
            const avatar = card.querySelector('.community-home-avatar');
            if (avatar) setAvatar(avatar, card.communityPost.author, null);
        }
        for (const item of renderedElements('.community-home-comment')) {
            if (!sameIdentity(item.communityComment, profile)) continue;
            const avatar = item.querySelector('.community-home-comment-avatar');
            if (avatar) setAvatar(avatar, item.communityComment.author, null);
        }
        if (data.isOwnProfile === true && currentViewer && sameIdentity(currentViewer, profile)) {
            currentViewer.avatarUrl = null;
            if (viewerAvatar) setAvatar(viewerAvatar, data.nickname || requestedHandle, null);
        }
    }

    function adoptViewer(viewer) {
        if (!viewer || typeof viewer !== 'object') return;
        const previousViewer = currentViewer;
        if (ownProfileSnapshot && !sameIdentity(viewer, ownProfileSnapshot)) ownProfileSnapshot = null;
        if (ownProfileSnapshot) {
            currentViewer = { ...viewer, nickname: ownProfileSnapshot.nickname, avatarUrl: ownProfileSnapshot.avatarUrl };
        } else {
            currentViewer = clearedProfileAvatars.some(profile => sameIdentity(viewer, profile))
                ? { ...viewer, avatarUrl: null } : viewer;
        }
        resolveOwnProfileRoute(currentViewer);
    }

    function renderedRoots() {
        return [mainContent, postsElement, postDetailContent, commentsPanel, ...savedFeedView,
            ...(suspendedProfileView ? suspendedProfileView.nodes : [])].filter(Boolean);
    }

    function renderedElements(selector) {
        const elements = new Set();
        for (const root of renderedRoots()) {
            if (root.nodeType !== 1) continue;
            if (root.matches(selector)) elements.add(root);
            root.querySelectorAll(selector).forEach(element => elements.add(element));
        }
        return elements;
    }

    function updateProfileLayout(layout, profile) {
        if (!layout) return;
        const name = layout.querySelector('.community-profile-name');
        const displayName = (typeof profile.nickname === 'string' && profile.nickname.trim()) || profile.handle;
        if (name) { name.textContent = displayName; name.hidden = !displayName; }
        const avatar = layout.querySelector('.community-profile-avatar');
        if (avatar) {
            avatar.communityAvatarCleared = !safeAvatarUrl(profile.avatarUrl);
            setAvatar(avatar, displayName, profile.avatarUrl, { preserveExisting: Boolean(profile.avatarUrl) });
            if (avatar.communityAvatarCleared) {
                for (const card of layout.querySelectorAll('.community-home-post')) {
                    const cardAvatar = card.querySelector('.community-home-avatar');
                    if (cardAvatar) copyProfileAvatar(cardAvatar, avatar, displayName);
                }
            }
        }
        setProfileDescription(layout.querySelector('.community-profile-description'), profile.description);
        setProfilePersonalInfo(layout.querySelector('.community-profile-info-panel'), profile);
        const cover = layout.querySelector('.community-profile-cover');
        if (cover) {
            cover.classList.add('is-own-profile');
            const editButton = cover.querySelector('.community-profile-cover-edit-button');
            const saveButton = cover.querySelector('.community-profile-cover-save-button');
            if (editButton) editButton.disabled = false;
            if (saveButton) saveButton.disabled = false;
        }
    }

    function onOwnProfileSnapshotChange(event) {
        const profile = event.detail;
        if (!profile || profile.success !== true || profile.isOwnProfile !== true
            || !identityKey(profile.username) || !identityKey(profile.handle)
            || (profile.avatarPresent === true && !safeAvatarUrl(profile.avatarUrl))
            || (currentViewer && !sameIdentity(currentViewer, profile))) return;
        ownProfileSnapshot = { ...profile, avatarUrl: safeAvatarUrl(profile.avatarUrl) };
        for (let index = clearedProfileAvatars.length - 1; index >= 0; index -= 1) {
            if (sameIdentity(clearedProfileAvatars[index], profile)) clearedProfileAvatars.splice(index, 1);
        }
        currentViewer = { ...(currentViewer || {}), username: profile.username, handle: profile.handle,
            nickname: profile.nickname, avatarUrl: ownProfileSnapshot.avatarUrl };

        for (const post of [...posts, ...profilePosts, detailOnlyPost, ...locallyPublishedPosts.values()]) applyOwnProfileToAuthor(post);
        for (const state of interactionStates.values()) state.comments.forEach(applyOwnProfileToAuthor);
        for (const card of renderedElements('.community-home-post')) {
            const post = card.communityPost;
            if (!sameIdentity(post, ownProfileSnapshot)) continue;
            applyOwnProfileToAuthor(post);
            const author = card.querySelector('.community-home-post-author');
            if (author) author.textContent = post.author;
            const link = card.querySelector('.community-home-post-avatar-link');
            if (link) {
                link.setAttribute('aria-label', `${post.author} profile`);
                if (link.communityProfileSeed) Object.assign(link.communityProfileSeed, { nickname: post.author, avatarUrl: post.avatarUrl });
            }
            const avatar = card.querySelector('.community-home-avatar');
            if (avatar) setAvatar(avatar, post.author, post.avatarUrl, { preserveExisting: Boolean(post.avatarUrl) });
        }
        for (const item of renderedElements('.community-home-comment')) {
            const comment = item.communityComment;
            if (!sameIdentity(comment, ownProfileSnapshot)) continue;
            applyOwnProfileToAuthor(comment);
            const author = item.querySelector('.community-home-comment-author');
            if (author) author.textContent = comment.author;
            const avatar = item.querySelector('.community-home-comment-avatar');
            if (avatar) setAvatar(avatar, comment.author, comment.avatarUrl, { preserveExisting: Boolean(comment.avatarUrl) });
        }
        for (const form of renderedElements('.community-home-comment-form')) {
            const avatar = form.querySelector('.community-home-comment-avatar');
            if (avatar) setAvatar(avatar, profile.nickname || profile.handle, ownProfileSnapshot.avatarUrl,
                { preserveExisting: Boolean(ownProfileSnapshot.avatarUrl) });
        }
        if (profileViewActive && identityKey(profilePostsUsername) === identityKey(profile.handle)) {
            profileLoadSequence += 1; // An older profile request must not undo this event.
            updateProfileLayout(mainContent.querySelector('.community-profile-layout'), ownProfileSnapshot);
            profileDataLoaded = true;
        }
        if (suspendedProfileView && identityKey(suspendedProfileView.username) === identityKey(profile.handle)) {
            profileLoadSequence += 1;
            const layout = suspendedProfileView.nodes.find(node => node.classList?.contains('community-profile-layout'));
            updateProfileLayout(layout, ownProfileSnapshot);
            profileDataLoaded = true;
        }
        // Update even when the feed is detached. Do not move or restore borrowed images.
        if (viewerAvatar && (profileViewActive || suspendedProfileView)) {
            setAvatar(viewerAvatar, profile.nickname || profile.handle, ownProfileSnapshot.avatarUrl,
                { preserveExisting: Boolean(ownProfileSnapshot.avatarUrl) });
        }
        renderViewer();
    }

    function formatDate(value) {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) return '';
        const locale = (window.SiteI18n && window.SiteI18n.locale) || document.documentElement.lang || 'en-GB';
        try {
            const snapshot = window.communityDisplayFormatSnapshot;
            if (snapshot && window.CommunityDisplayFormat) {
                return window.CommunityDisplayFormat.formatDateTime(date, locale, snapshot);
            }
            return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
        } catch (_) {
            return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
        }
    }

    function renderCommunityDateTime(time, value) {
        const formatted = formatDate(value);
        const locale = (window.SiteI18n && window.SiteI18n.locale) || document.documentElement.lang || 'en-GB';
        const marker = String(locale).toLowerCase().startsWith('zh')
            ? /(上午|下午)(?=\s*\d{1,2}:\d{2})/.exec(formatted)
            : null;
        if (!marker) {
            time.textContent = formatted;
            return;
        }

        time.textContent = '';
        const before = formatted.slice(0, marker.index);
        const after = formatted.slice(marker.index + marker[0].length);
        if (before) {
            const beforeNode = document.createElement('span');
            beforeNode.textContent = before;
            time.append(beforeNode);
        }
        const markerNode = document.createElement('span');
        markerNode.className = 'community-time-period';
        markerNode.textContent = marker[0];
        time.append(markerNode);
        if (after) {
            const afterNode = document.createElement('span');
            afterNode.textContent = after;
            time.append(afterNode);
        }
    }

    function refreshRenderedDates() {
        for (const selector of ['.community-home-post', '.community-home-comment', '.community-notification-item']) {
            for (const container of renderedElements(selector)) {
                for (const time of container.querySelectorAll('time')) {
                    if (time.dateTime) renderCommunityDateTime(time, time.dateTime);
                }
            }
        }
        for (const layout of renderedElements('.community-profile-layout')) renderProfilePersonalInfo(layout);
    }

    function refreshRenderedLanguage() {
        refreshRenderedDates();
        for (const [selector, key] of [
            ['.community-profile-badge-official', 'communityProfileBadgeOfficialVerified'],
            ['.community-profile-badge-employee', 'communityProfileBadgeOfficialEmployee'],
            ['.community-profile-badge-community', 'communityProfileBadgeCommunityCare'],
            ['.community-profile-badge-membership', 'communityProfileBadgeMembership']
        ]) {
            for (const badge of renderedElements(selector)) {
                badge.setAttribute('aria-label', translate(key));
                badge.title = translate(key);
            }
        }
        for (const card of renderedElements('.community-home-post')) {
            const post = card.communityPost;
            if (!post) continue;
            syncPostFooter(post, card);
            const menu = card.querySelector('.community-home-post-menu');
            const toggle = card.querySelector('.community-home-post-menu-toggle');
            if (menu) menu.setAttribute('aria-label', translate('communityPostOptions'));
            if (toggle) toggle.setAttribute('aria-label', translate('communityPostOptions'));
            card.querySelector('.community-home-post-visibility-toggle')?.communitySyncVisibilityAction?.();
            const deleteLabel = card.querySelector('.community-home-post-delete')?.querySelectorAll('span')[1];
            if (deleteLabel) deleteLabel.textContent = translate('communityDeletePost');
            card.querySelector('.community-home-post-add-friend')?.communitySyncFriendRequestAction?.();
            const rows = card.querySelectorAll('.community-home-post-meta-tooltip-row');
            for (const [index, key] of ['communityPostPublished', 'communityPostLastEdited'].entries()) {
                const label = rows[index]?.querySelectorAll('span')[1];
                if (label) label.textContent = translate(key);
                const trigger = card.querySelector('.community-home-post-footer-meta-stack')?.querySelectorAll('button')[index];
                if (trigger) trigger.setAttribute('aria-label', translate(key));
            }
            const editedTime = rows[1]?.querySelector('time');
            if (editedTime && !editedTime.dateTime) editedTime.textContent = translate('communityPostNoChanges');
        }
        for (const empty of renderedElements('.community-home-empty')) {
            const heading = empty.querySelector('h3');
            const description = empty.querySelector('p');
            if (heading) heading.textContent = translate('communityEmptyPosts');
            if (description) description.textContent = translate('communityEmptyDescription');
        }
        if (postDetailStatusKey && !postDetailStatus.hidden) postDetailStatus.textContent = translate(postDetailStatusKey);
        if (profileViewActive) {
            const status = mainContent.querySelector('.community-profile-posts-status');
            const message = profilePostsStatusKey || (profilePostsLoaded && !profilePosts.length ? 'communityEmptyPosts' : null);
            if (status && message) status.textContent = translate(message);
            const more = mainContent.querySelector('.community-profile-posts-more');
            if (more) more.textContent = translate(profilePostsStatusKey ? 'communityPostRetryComments' : 'communityLoadMoreAction');
        }
        if (commentsPanel.querySelector('.community-home-comment-form')) {
            const state = interactionStates.get(activeDetailPostId);
            commentsPanel.setAttribute('aria-label', translate('communityPostCommentsHeading'));
            commentsHeading.textContent = translate('communityPostCommentsHeading');
            const input = commentsPanel.querySelector('.community-home-comment-input');
            if (input) {
                input.placeholder = translate('communityPostCommentPlaceholder');
                input.setAttribute('aria-label', input.placeholder);
            }
            const submit = commentsPanel.querySelector('.community-home-comment-submit');
            if (submit) {
                const label = translate(state?.commentsPosting ? 'communityPostCommentPosting' : 'communityPostCommentSubmit');
                submit.setAttribute('aria-label', label);
                submit.title = label;
                const text = submit.querySelector('.community-home-sr-only');
                if (text) text.textContent = label;
            }
            const list = commentsPanel.querySelector('.community-home-comments-list');
            if (list) list.setAttribute('aria-label', translate('communityPostCommentsHeading'));
            const empty = commentsPanel.querySelector('.community-home-comments-empty');
            if (empty) empty.textContent = translate('communityPostNoComments');
            const recent = commentsPanel.querySelector('.community-home-comments-recent-only');
            if (recent) recent.textContent = translate('communityPostCommentsRecentOnly');
            const status = commentsPanel.querySelector('.community-home-comments-status');
            if (status && state?.commentsStatusKey) status.textContent = translate(state.commentsStatusKey);
            const retry = commentsPanel.querySelector('.community-home-comments-retry');
            if (retry) retry.textContent = translate('communityPostRetryComments');
        }
    }

    function setRegistrationLinks() {
        const returnUrl = `${window.location.origin}/community.html`;
        const destination = new URL(`/next=${encodeURIComponent(returnUrl)}`, 'https://connect.specialgo.net');
        for (const link of [postRegistrationLink, postsRegistrationLink]) {
            if (link) link.href = destination.href;
        }
    }

    function redirectToCommunityConnectionIfRequired(error) {
        if (!error || error.registrationRequired !== true) return false;
        const returnUrl = `${window.location.origin}/community.html`;
        const destination = new URL(`/next=${encodeURIComponent(returnUrl)}`, 'https://connect.specialgo.net');
        window.location.replace(destination.href);
        return true;
    }

    function closeOpenPostMenus(restoreFocus = false) {
        for (const menu of document.querySelectorAll('.community-home-post-menu')) {
            if (menu.hidden) continue;
            const toggle = menu.parentElement && menu.parentElement.querySelector('.community-home-post-menu-toggle');
            const shouldClose = menu.classList.contains('is-visible')
                || (toggle && toggle.getAttribute('aria-expanded') === 'true');
            if (!shouldClose) {
                if (restoreFocus && toggle) toggle.focus({ preventScroll: true });
                continue;
            }
            menu.classList.remove('is-visible');
            menu.inert = true;
            if (toggle) {
                toggle.setAttribute('aria-expanded', 'false');
                if (restoreFocus) toggle.focus({ preventScroll: true });
            }
            const pendingClose = postMenuCloseTimers.get(menu);
            if (pendingClose !== undefined) window.clearTimeout(pendingClose);
            const closeTimer = window.setTimeout(() => {
                if (!menu.classList.contains('is-visible')) menu.hidden = true;
                postMenuCloseTimers.delete(menu);
            }, 160);
            postMenuCloseTimers.set(menu, closeTimer);
        }
    }

    function interactionState(post) {
        if (!post || !post.id) return {};
        if (!interactionStates.has(post.id)) {
            interactionStates.set(post.id, {
                reactionPending: false,
                bookmarkPending: false,
                friendRequestPending: false,
                sharing: false,
                actionStatusKey: null,
                commentsLoaded: false,
                commentsLoading: false,
                commentsPosting: false,
                comments: [],
                commentsHasMore: false,
                commentsStatusKey: null,
                commentDraft: ''
            });
        }
        return interactionStates.get(post.id);
    }

    function findPostById(postId) {
        return profilePosts.find(post => post.id === postId)
            || posts.find(post => post.id === postId)
            || (detailOnlyPost && detailOnlyPost.id === postId ? detailOnlyPost : null);
    }

    function postCardFor(postId) {
        const profileList = profileViewActive && mainContent.querySelector('.community-profile-posts');
        const profileCards = profileList ? profileList.querySelectorAll('.community-home-post') : [];
        return [...profileCards, ...postDetailContent.querySelectorAll('.community-home-post'), ...postsElement.querySelectorAll('.community-home-post')]
            .find(card => card.dataset.postId === postId) || null;
    }

    function setPostMetaTooltipOpen(metric, open, restoreFocus = false) {
        const tooltipId = metric?.getAttribute('aria-controls');
        const tooltip = tooltipId ? document.getElementById(tooltipId) : null;
        if (!tooltip) return;
        const relatedMetrics = Array.from(document.querySelectorAll('.community-home-post-meta-trigger'))
            .filter(trigger => trigger.getAttribute('aria-controls') === tooltipId);
        const pending = viewTooltipCloseTimers.get(tooltip);
        if (pending !== undefined) {
            window.clearTimeout(pending);
            viewTooltipCloseTimers.delete(tooltip);
        }
        relatedMetrics.forEach(trigger => trigger.setAttribute('aria-expanded', String(open)));
        if (open) {
            tooltip.hidden = false;
            relatedMetrics.forEach(trigger => trigger.closest('.community-home-post-meta-wrap')?.classList.add('is-open'));
            window.requestAnimationFrame(() => {
                if (relatedMetrics.some(trigger => trigger.getAttribute('aria-expanded') === 'true')) tooltip.classList.add('is-visible');
            });
            return;
        }
        tooltip.classList.remove('is-visible');
        relatedMetrics.forEach(trigger => trigger.closest('.community-home-post-meta-wrap')?.classList.remove('is-open'));
        if (restoreFocus) metric.focus({ preventScroll: true });
        const timer = window.setTimeout(() => {
            if (!relatedMetrics.some(trigger => trigger.getAttribute('aria-expanded') === 'true')) tooltip.hidden = true;
            viewTooltipCloseTimers.delete(tooltip);
        }, 160);
        viewTooltipCloseTimers.set(tooltip, timer);
    }

    function formattedCount(value) {
        const count = Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
        const locale = (window.SiteI18n && window.SiteI18n.locale) || document.documentElement.lang || 'en-GB';
        try { return count.toLocaleString(locale); } catch (_) { return String(count); }
    }

    function syncPostFooter(post, article) {
        if (!article) return;
        const state = interactionState(post);
        const isOwnPost = sameIdentity(currentViewer, post);
        const actionRowPending = state.reactionPending || state.bookmarkPending || state.sharing;
        const labels = {
            like: ['communityPostLike', post.likeCount],
            dislike: ['communityPostDislike', null],
            save: ['communityPostSave', post.bookmarkCount],
            comment: ['communityPostComment', post.commentCount],
            share: ['communityPostShare', null]
        };
        for (const [action, [labelKey, value]] of Object.entries(labels)) {
            const button = article.querySelector(`[data-post-action="${action}"]`);
            if (!button) continue;
            const hasCount = value !== null && Number.isSafeInteger(Number(value)) && Number(value) > 0;
            const count = hasCount ? formattedCount(value) : null;
            button.setAttribute('aria-label', count === null ? translate(labelKey) : `${translate(labelKey)} (${count})`);
            const countElement = button.querySelector('.community-home-post-action-count');
            if (countElement) {
                countElement.hidden = !hasCount;
                if (hasCount) countElement.textContent = count;
            }
            if (action === 'like' || action === 'dislike') {
                const active = post.viewerReaction === action;
                button.setAttribute('aria-pressed', String(active));
                button.classList.toggle('is-selected', active);
                button.disabled = actionRowPending || (action === 'dislike' && isOwnPost);
            } else if (action === 'save') {
                button.setAttribute('aria-pressed', String(post.isSaved === true));
                button.classList.toggle('is-selected', post.isSaved === true);
                button.disabled = actionRowPending;
            } else if (action === 'comment') {
                button.setAttribute('aria-controls', commentsSection.id);
                button.disabled = actionRowPending;
            } else {
                button.disabled = actionRowPending || state.sharing;
                if (action === 'share') button.classList.toggle('is-sharing', state.sharing);
            }
            button.setAttribute('aria-busy', String(
                (action === 'like' || action === 'dislike') && state.reactionPending
                || action === 'save' && state.bookmarkPending
                || action === 'share' && state.sharing
            ));
        }
        {
            const hasViews = Number.isSafeInteger(Number(post.viewCount)) && Number(post.viewCount) > 0;
            const metric = article.querySelector('.community-home-post-view-metric');
            if (metric) metric.setAttribute('aria-label', hasViews ? `${translate('communityPostViews')} (${formattedCount(post.viewCount)})` : translate('communityPostViews'));
            const tooltip = article.querySelector('.community-home-post-view-tooltip');
            if (tooltip) tooltip.textContent = `${translate('communityPostViews')}：${formattedCount(post.viewCount)}`;
        }
        const status = article.querySelector('.community-home-post-action-status');
        if (status) {
            status.hidden = !state.actionStatusKey;
            status.textContent = state.actionStatusKey ? translate(state.actionStatusKey) : '';
            status.classList.toggle('is-success', [
                'communityPostShareCopied'
            ].includes(state.actionStatusKey));
        }
    }

    function applyInteractionStats(post, data) {
        for (const key of ['likeCount', 'dislikeCount', 'commentCount', 'bookmarkCount', 'viewCount']) {
            if (Number.isSafeInteger(Number(data[key])) && Number(data[key]) >= 0) post[key] = Number(data[key]);
        }
        if (data.viewerReaction === null || data.viewerReaction === 'like' || data.viewerReaction === 'dislike') {
            post.viewerReaction = data.viewerReaction;
        }
        if (typeof data.isSaved === 'boolean') post.isSaved = data.isSaved;
    }

    async function requestPostAction(post, path, method, body) {
        const response = await fetch(`${endpoint}/${encodeURIComponent(post.id)}${path}`, {
            method,
            credentials: 'include',
            cache: 'no-store',
            headers: body === undefined
                ? { Accept: 'application/json' }
                : { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return readResponse(response);
    }

    function friendRequestKey(post) {
        return typeof post?.username === 'string' ? post.username.toLocaleLowerCase() : '';
    }

    function friendRequestStatusFor(post) {
        const key = friendRequestKey(post);
        return (key && friendRequestOverrides.get(key)) || post?.friendRequestStatus || 'none';
    }

    function syncFriendRequestMenu(button, label, post) {
        if (!button || !label) return;
        const key = friendRequestKey(post);
        const status = friendRequestStatusFor(post);
        const pending = Boolean(key && pendingFriendRequests.has(key));
        const removing = Boolean(key && pendingFriendRemovals.has(key));
        const scheduled = Boolean(key && pendingFriendRequestSchedule?.key === key);
        const blockedBySchedule = Boolean(pendingFriendRequestSchedule && !scheduled);
        const labelKey = status === 'accepted' ? 'communityFriendRemove'
            : status === 'incoming_pending' ? 'communityFriendRequestAccept'
                : status === 'outgoing_pending' ? 'communityFriendRequestCancel'
                    : 'communityAddFriend';
        label.textContent = translate(labelKey);
        button.querySelector('.community-home-post-add-friend-icon')?.classList.toggle('is-remove-friend', status === 'accepted');
        button.disabled = removing || pending || scheduled || blockedBySchedule;
        button.setAttribute('aria-busy', String(pending || removing || scheduled));
        button.setAttribute('aria-label', translate(labelKey));
    }

    function syncFriendRequestActionsForUser(username) {
        const key = String(username || '').toLocaleLowerCase();
        if (!key) return;
        for (const card of document.querySelectorAll('.community-home-post')) {
            const post = findPostById(card.dataset.postId);
            if (!post || friendRequestKey(post) !== key) continue;
            card.querySelector('.community-home-post-add-friend')?.communitySyncFriendRequestAction?.();
        }
    }

    function updateFriendRequestStatus(username, status) {
        const key = String(username || '').toLocaleLowerCase();
        if (!key) return;
        friendRequestOverrides.set(key, status);
        const models = new Set([
            ...posts,
            ...(Array.isArray(profilePosts) ? profilePosts : []),
            ...(detailOnlyPost ? [detailOnlyPost] : [])
        ]);
        for (const post of models) {
            if (friendRequestKey(post) === key) post.friendRequestStatus = status;
        }
        syncFriendRequestActionsForUser(key);
    }

    async function removeFriend(post, menuToggle) {
        const key = friendRequestKey(post);
        const status = friendRequestStatusFor(post);
        if (!key || !post?.handle || !['accepted', 'outgoing_pending'].includes(status) || pendingFriendRemovals.has(key)) return;

        const state = interactionState(post);
        pendingFriendRemovals.add(key);
        state.actionStatusKey = null;
        syncFriendRequestActionsForUser(key);
        closeOpenPostMenus(true);

        try {
            const response = await fetch('/community-api/friend-requests', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipientHandle: post.handle, action: 'remove' })
            });
            const result = await readResponse(response);
            if (result.status !== 'removed') throw new Error('Community friendship-removal response is invalid');
            if (status === 'accepted') {
                communityFriendItems = communityFriendItems.filter(friend => String(friend.username || '').toLocaleLowerCase() !== key);
                renderCommunityFriends();
            }
            updateFriendRequestStatus(post.username, 'none');
            state.actionStatusKey = null;
        } catch (error) {
            state.actionStatusKey = postInteractionErrorKey(error, 'communityFriendRemoveError');
        } finally {
            pendingFriendRemovals.delete(key);
            syncFriendRequestActionsForUser(key);
            syncPostFooter(post, postCardFor(post.id));
            if (menuToggle && document.activeElement !== menuToggle && menuToggle.isConnected) {
                menuToggle.focus({ preventScroll: true });
            }
        }
    }

    function sendFriendRequest(post, button, label, menuToggle) {
        const key = friendRequestKey(post);
        const status = friendRequestStatusFor(post);
        if (!key || !post?.handle || status === 'accepted' || status === 'outgoing_pending' || pendingFriendRequests.has(key)) return;
        if (status === 'incoming_pending') return submitFriendRequest(post, menuToggle);
        if (status !== 'none' || pendingFriendRequestSchedule) return;

        const schedule = {
            key, post, button, label, menuToggle, timer: null, resetTimer: null,
            mouseHovering: false, touching: false, textSelected: false,
            touchStartX: null, touchStartY: null, touchPointerId: null
        };
        pendingFriendRequestSchedule = schedule;
        syncAllFriendRequestActions();
        closeOpenPostMenus(true);
        showFriendRequestToast();
        startFriendRequestSendTimer(schedule);
    }

    async function submitFriendRequest(post, menuToggle) {
        const key = friendRequestKey(post);
        const status = friendRequestStatusFor(post);
        if (!key || !post?.handle || status === 'outgoing_pending' || status === 'accepted' || pendingFriendRequests.has(key)) return;

        const state = interactionState(post);
        pendingFriendRequests.add(key);
        state.friendRequestPending = true;
        state.actionStatusKey = null;
        syncFriendRequestActionsForUser(key);
        syncPostFooter(post, postCardFor(post.id));
        closeOpenPostMenus(true);

        try {
            const response = await fetch('/community-api/friend-requests', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipientHandle: post.handle })
            });
            const result = await readResponse(response);
            if (result.status === 'pending') {
                updateFriendRequestStatus(post.username, 'outgoing_pending');
                state.actionStatusKey = null;
            } else if (result.status === 'accepted') {
                updateFriendRequestStatus(post.username, 'accepted');
                state.actionStatusKey = null;
            } else {
                throw new Error('Community friend-request response is invalid');
            }
        } catch (error) {
            state.actionStatusKey = error?.status === 429
                ? 'communityFriendRequestRateLimit'
                : postInteractionErrorKey(error, 'communityFriendRequestError');
        } finally {
            pendingFriendRequests.delete(key);
            state.friendRequestPending = false;
            syncFriendRequestActionsForUser(key);
            syncPostFooter(post, postCardFor(post.id));
            if (menuToggle && document.activeElement !== menuToggle && menuToggle.isConnected) {
                menuToggle.focus({ preventScroll: true });
            }
        }
    }

    async function setPostReaction(post, reaction) {
        const state = interactionState(post);
        if (state.reactionPending || !currentViewer || !post.id
            || (reaction === 'dislike' && sameIdentity(currentViewer, post))) return;
        state.reactionPending = true;
        state.actionStatusKey = null;
        syncPostFooter(post, postCardFor(post.id));
        try {
            const nextReaction = post.viewerReaction === reaction ? null : reaction;
            const data = await requestPostAction(post, '/reaction', 'PUT', { reaction: nextReaction });
            applyInteractionStats(post, data);
            if (reaction === 'dislike' && dislikeHintCard?.classList.contains('is-visible')
                && dislikeHintCard.parentElement?.parentElement === postCardFor(post.id)) hideDislikeHint();
        } catch (error) {
            state.actionStatusKey = reaction === 'dislike' && error?.status === 403 && sameIdentity(currentViewer, post)
                ? null
                : postInteractionErrorKey(error, 'communityPostActionError');
        } finally {
            state.reactionPending = false;
            syncPostFooter(post, postCardFor(post.id));
        }
    }

    async function togglePostBookmark(post) {
        const state = interactionState(post);
        if (state.bookmarkPending || !currentViewer || !post.id) return;
        state.bookmarkPending = true;
        state.actionStatusKey = null;
        syncPostFooter(post, postCardFor(post.id));
        try {
            const data = await requestPostAction(post, '/bookmark', 'PUT', { saved: post.isSaved !== true });
            applyInteractionStats(post, data);
        } catch (error) {
            state.actionStatusKey = postInteractionErrorKey(error, 'communityPostActionError');
        } finally {
            state.bookmarkPending = false;
            syncPostFooter(post, postCardFor(post.id));
        }
    }

    async function copyText(value) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(value);
            return;
        }
        const input = document.createElement('textarea');
        input.value = value;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.append(input);
        input.select();
        const copied = document.execCommand('copy');
        input.remove();
        if (!copied) throw new Error('Clipboard is unavailable');
    }

    async function sharePost(post) {
        const state = interactionState(post);
        if (state.sharing || !post.id) return;
        state.sharing = true;
        state.actionStatusKey = null;
        syncPostFooter(post, postCardFor(post.id));
        const shareUrl = new URL('/community', window.location.origin);
        shareUrl.searchParams.set('post', post.id);
        try {
            if (typeof navigator.share === 'function') {
                try {
                    await navigator.share({ title: post.author || translate('communityUpdatesLabel'), text: post.content || '', url: shareUrl.href });
                    return;
                } catch (error) {
                    if (error && error.name === 'AbortError') return;
                }
            }
            await copyText(shareUrl.href);
            state.actionStatusKey = 'communityPostShareCopied';
        } catch (_) {
            state.actionStatusKey = 'communityPostShareError';
        } finally {
            state.sharing = false;
            syncPostFooter(post, postCardFor(post.id));
        }
    }

    async function recordPostView(post) {
        if (!post.id || requestedViewPostIds.has(post.id) || !currentViewer || currentViewer.username === post.username) return;
        requestedViewPostIds.add(post.id);
        try {
            const data = await requestPostAction(post, '/views', 'POST');
            if (Number.isSafeInteger(Number(data.viewCount)) && Number(data.viewCount) >= 0) post.viewCount = Number(data.viewCount);
            syncPostFooter(post, postCardFor(post.id));
        } catch (_) {
            requestedViewPostIds.delete(post.id);
        }
    }

    function observePostViews() {
        if (postViewObserver) postViewObserver.disconnect();
        for (const timer of pendingViewTimers.values()) window.clearTimeout(timer);
        pendingViewTimers.clear();
        if (typeof window.IntersectionObserver !== 'function' || !currentViewer) return;
        postViewObserver = new window.IntersectionObserver(entries => {
            for (const entry of entries) {
                const card = entry.target;
                const post = findPostById(card.dataset.postId);
                if (entry.isIntersecting && entry.intersectionRatio >= 0.5 && document.visibilityState === 'visible' && post) {
                    if (pendingViewTimers.has(card)) continue;
                    const timer = window.setTimeout(() => {
                        pendingViewTimers.delete(card);
                        if (card.isConnected && document.visibilityState === 'visible') recordPostView(post);
                    }, 800);
                    pendingViewTimers.set(card, timer);
                } else {
                    const timer = pendingViewTimers.get(card);
                    if (timer !== undefined) window.clearTimeout(timer);
                    pendingViewTimers.delete(card);
                }
            }
        }, { threshold: [0.5] });
        const profileList = profileViewActive && mainContent.querySelector('.community-profile-posts');
        const cards = profileList
            ? profileList.querySelectorAll('.community-home-post')
            : [...postsElement.querySelectorAll('.community-home-post'), ...postDetailContent.querySelectorAll('.community-home-post')];
        for (const card of cards) postViewObserver.observe(card);
    }

    function renderCommentsPanel(post, panel) {
        const state = interactionState(post);
        if (!post || activeDetailPostId !== post.id) return;
        panel.replaceChildren();
        panel.setAttribute('aria-label', translate('communityPostCommentsHeading'));
        commentsHeading.textContent = translate('communityPostCommentsHeading');

        if (state.commentsHasMore) {
            const recentOnly = document.createElement('p');
            recentOnly.className = 'community-home-comments-recent-only';
            recentOnly.textContent = translate('communityPostCommentsRecentOnly');
            panel.append(recentOnly);
        }

        const form = document.createElement('form');
        form.className = 'community-home-comment-form';
        const avatar = document.createElement('div');
        avatar.className = 'community-home-comment-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        setAvatar(avatar, currentViewer && (currentViewer.handle || currentViewer.username), currentViewer && currentViewer.avatarUrl);
        const composerBody = document.createElement('div');
        composerBody.className = 'community-home-comment-composer-body';
        const textarea = document.createElement('textarea');
        textarea.className = 'community-home-comment-input';
        textarea.rows = 3;
        textarea.placeholder = translate('communityPostCommentPlaceholder');
        textarea.setAttribute('aria-label', translate('communityPostCommentPlaceholder'));
        textarea.value = state.commentDraft;
        textarea.disabled = state.commentsPosting;
        const composerFooter = document.createElement('div');
        composerFooter.className = 'community-home-comment-composer-footer';
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'community-home-comment-submit';
        submit.disabled = state.commentsPosting || !state.commentDraft.trim();
        const submitLabel = translate(state.commentsPosting ? 'communityPostCommentPosting' : 'communityPostCommentSubmit');
        submit.setAttribute('aria-label', submitLabel);
        submit.title = submitLabel;
        const submitIcon = document.createElement('span');
        submitIcon.className = 'community-home-comment-send-icon';
        submitIcon.setAttribute('aria-hidden', 'true');
        const submitText = document.createElement('span');
        submitText.className = 'community-home-sr-only';
        submitText.textContent = submitLabel;
        submit.append(submitIcon, submitText);
        textarea.addEventListener('input', () => {
            state.commentDraft = textarea.value;
            submit.disabled = state.commentsPosting || !textarea.value.trim();
        });
        composerFooter.append(submit);
        composerBody.append(textarea, composerFooter);
        form.append(avatar, composerBody);
        form.addEventListener('submit', event => submitPostComment(event, post, panel));
        panel.append(form);

        const list = document.createElement('div');
        list.className = 'community-home-comments-list';
        list.setAttribute('aria-live', 'polite');
        list.setAttribute('role', 'feed');
        list.setAttribute('aria-label', translate('communityPostCommentsHeading'));
        if (!state.commentsLoading && state.commentsLoaded && !state.comments.length) {
            const empty = document.createElement('p');
            empty.className = 'community-home-comments-empty';
            empty.textContent = translate('communityPostNoComments');
            list.append(empty);
        } else {
            for (const comment of state.comments) {
                applyOwnProfileToAuthor(comment);
                const item = document.createElement('article');
                item.className = 'community-home-comment community-comment-card';
                item.communityComment = comment;
                const commentAvatar = document.createElement('div');
                commentAvatar.className = 'community-home-comment-avatar';
                commentAvatar.setAttribute('aria-hidden', 'true');
                setAvatar(commentAvatar, comment.handle || comment.username || comment.author, comment.avatarUrl);
                const commentAvatarWrap = document.createElement('span');
                commentAvatarWrap.className = 'community-home-comment-avatar-wrap';
                commentAvatarWrap.append(commentAvatar);
                const commentAvatarBadgeSlot = createCommunityAvatarBadgeSlot(comment.username);
                if (commentAvatarBadgeSlot) commentAvatarWrap.append(commentAvatarBadgeSlot);
                const commentContent = document.createElement('div');
                commentContent.className = 'community-home-comment-content';
                const meta = document.createElement('div');
                meta.className = 'community-home-comment-meta';
                const author = document.createElement('strong');
                author.textContent = comment.author || comment.handle || comment.username || translate('communityMember');
                author.className = 'community-home-comment-author';
                appendNicknameBadges(meta, comment.username, { hasSponsorBadge: comment.hasSponsorBadge === true });
                meta.append(author);
                const time = document.createElement('time');
                time.className = 'community-home-comment-time';
                const createdAt = new Date(comment.createdAt);
                if (Number.isFinite(createdAt.getTime())) time.dateTime = createdAt.toISOString();
                renderCommunityDateTime(time, comment.createdAt);
                meta.append(time);
                const content = document.createElement('p');
                content.className = 'community-home-comment-body';
                content.textContent = comment.content || '';
                commentContent.append(meta, content);
                item.append(commentAvatarWrap, commentContent);
                list.append(item);
            }
        }
        panel.append(list);

        if (state.commentsStatusKey) {
            const status = document.createElement('p');
            status.className = 'community-home-comments-status';
            status.setAttribute('role', 'status');
            status.textContent = translate(state.commentsStatusKey);
            panel.append(status);
            if (state.commentsStatusKey === 'communityPostCommentLoadError') {
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.className = 'community-home-comments-retry';
                retry.textContent = translate('communityPostRetryComments');
                retry.addEventListener('click', () => loadPostComments(post, panel));
                panel.append(retry);
            }
        }
    }

    function renderLoadedComments(post, panel) {
        if (activeDetailPostId !== post.id) return;
        const form = panel.querySelector('.community-home-comment-form');
        if (!form) {
            renderCommentsPanel(post, panel);
            return;
        }
        // Keep the live form in place: detaching it loses focus, selection and IME state.
        const rendered = document.createElement('div');
        renderCommentsPanel(post, rendered);
        for (const child of Array.from(panel.children)) if (child !== form) child.remove();
        for (const child of Array.from(rendered.children)) {
            if (child.classList.contains('community-home-comment-form')) continue;
            if (child.classList.contains('community-home-comments-recent-only')) panel.insertBefore(child, form);
            else panel.append(child);
        }
    }

    async function loadPostComments(post, panel) {
        const state = interactionState(post);
        if (state.commentsLoading) return;
        state.commentsLoading = true;
        state.commentsStatusKey = null;
        renderCommentsPanel(post, panel);
        try {
            const data = await requestPostAction(post, '/comments', 'GET');
            state.comments = Array.isArray(data.comments) ? data.comments.map(applyOwnProfileToAuthor) : [];
            state.commentsHasMore = data.hasMore === true;
            state.commentsLoaded = true;
            if (Number.isSafeInteger(Number(data.commentCount))) post.commentCount = Number(data.commentCount);
        } catch (error) {
            state.commentsStatusKey = postInteractionErrorKey(error, 'communityPostCommentLoadError');
        } finally {
            state.commentsLoading = false;
            syncPostFooter(post, postCardFor(post.id));
            renderLoadedComments(post, panel);
        }
    }

    async function submitPostComment(event, post, panel) {
        event.preventDefault();
        const state = interactionState(post);
        const form = event.currentTarget;
        const textarea = form.querySelector('textarea');
        const content = textarea ? textarea.value.trim() : '';
        if (!content || state.commentsPosting || Array.from(content).length > 2000) {
            if (Array.from(content).length > 2000) state.commentsStatusKey = 'communityPostCommentTooLong';
            renderCommentsPanel(post, panel);
            return;
        }
        state.commentsPosting = true;
        state.commentsStatusKey = null;
        renderCommentsPanel(post, panel);
        try {
            const data = await requestPostAction(post, '/comments', 'POST', { content });
            if (!data.comment || typeof data.comment !== 'object') throw new Error('Invalid comment response');
            state.comments.push(applyOwnProfileToAuthor(data.comment));
            state.commentsLoaded = true;
            state.commentDraft = '';
            if (Number.isSafeInteger(Number(data.commentCount))) post.commentCount = Number(data.commentCount);
        } catch (error) {
            state.commentsStatusKey = error && error.status === 429
                ? 'communityPostCommentRateLimit'
                : error && error.status === 400
                    ? 'communityPostCommentTooLong'
                    : postInteractionErrorKey(error, 'communityPostCommentPublishError');
        } finally {
            state.commentsPosting = false;
            syncPostFooter(post, postCardFor(post.id));
            renderCommentsPanel(post, panel);
            const nextInput = panel.querySelector('.community-home-comment-input');
            if (nextInput && !state.commentsStatusKey && activeDetailPostId === post.id) {
                nextInput.focus({ preventScroll: true });
            }
        }
    }

    function createPostFooter(post, article) {
        const footer = document.createElement('div');
        footer.className = 'community-home-post-footer';
        const primaryGroup = document.createElement('div');
        primaryGroup.className = 'community-home-post-footer-group';
        const secondaryGroup = document.createElement('div');
        secondaryGroup.className = 'community-home-post-footer-group community-home-post-footer-secondary-group';
        const primaryIcons = [
            ['communityPostLike', 'like'],
            ['communityPostDislike', 'dislike'],
            ['communityPostSave', 'save'],
            ['communityPostComment', 'comment'],
            ['communityPostShare', 'share']
        ];
        function appendIcon(group, [labelKey, iconName]) {
            const action = iconName;
            const button = document.createElement('button');
            button.className = `community-home-post-action community-home-post-action-${action}`;
            button.type = 'button';
            button.dataset.postAction = action;
            if (action === 'comment') button.setAttribute('aria-controls', commentsSection.id);
            const icon = document.createElement('span');
            icon.className = `community-home-post-footer-icon community-home-post-footer-icon-${iconName}`;
            icon.setAttribute('aria-hidden', 'true');
            button.append(icon);
            if (action === 'like' || action === 'save' || action === 'comment') {
                const count = document.createElement('span');
                count.className = 'community-home-post-action-count';
                const value = post[`${action === 'comment' ? 'comment' : action === 'save' ? 'bookmark' : action}Count`];
                count.textContent = formattedCount(value);
                count.hidden = !(Number.isSafeInteger(Number(value)) && Number(value) > 0);
                button.append(count);
            }
            if (action === 'dislike') {
                let activePress = null;
                const finishPress = (event, cancelled) => {
                    const press = activePress;
                    if (!press || (press.pointerId !== null && event.pointerId !== undefined && event.pointerId !== press.pointerId)) return;
                    if (press.timer !== null) window.clearTimeout(press.timer);
                    activePress = null;
                    if (!cancelled && !press.triggered) showDislikeHint(footer, button);
                };
                button.addEventListener('pointerdown', event => {
                    if (button.disabled || event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
                    if (activePress?.timer !== null && activePress?.timer !== undefined) window.clearTimeout(activePress.timer);
                    const press = {
                        pointerId: event.pointerId === undefined ? null : event.pointerId,
                        startX: Number.isFinite(event.clientX) ? event.clientX : null,
                        startY: Number.isFinite(event.clientY) ? event.clientY : null,
                        timer: null,
                        triggered: false
                    };
                    activePress = press;
                    if (event.pointerId !== undefined && typeof button.setPointerCapture === 'function') {
                        try { button.setPointerCapture(event.pointerId); } catch (_) { /* Continue without capture if the browser rejects it. */ }
                    }
                    press.timer = window.setTimeout(() => {
                        if (activePress !== press) return;
                        press.timer = null;
                        press.triggered = true;
                        if (button.disabled || sameIdentity(currentViewer, post)) return;
                        setPostReaction(post, 'dislike');
                    }, 200);
                });
                button.addEventListener('pointerup', event => finishPress(event, false));
                button.addEventListener('pointercancel', event => finishPress(event, true));
                button.addEventListener('lostpointercapture', event => finishPress(event, true));
                button.addEventListener('pointermove', event => {
                    const press = activePress;
                    if (!press || press.startX === null || press.startY === null) return;
                    const dx = event.clientX - press.startX;
                    const dy = event.clientY - press.startY;
                    if (Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) > 10) finishPress(event, true);
                });
                button.addEventListener('contextmenu', event => event.preventDefault());
            }
            button.addEventListener('click', event => {
                if (action === 'dislike') {
                    if (event.detail !== 0) return;
                    setPostReaction(post, action);
                } else if (action === 'like') setPostReaction(post, action);
                else if (action === 'save') togglePostBookmark(post);
                else if (action === 'comment') handleCommentAction(post);
                else if (action === 'share') sharePost(post);
            });
            group.append(button);
        }
        primaryIcons.forEach(item => appendIcon(primaryGroup, item));
        const viewWrap = document.createElement('span');
        viewWrap.className = 'community-home-post-meta-wrap community-home-post-meta-wrap-views';
        const views = document.createElement('button');
        views.type = 'button';
        views.className = 'community-home-post-view-metric community-home-post-meta-trigger';
        views.setAttribute('aria-label', translate('communityPostViews'));
        views.setAttribute('aria-expanded', 'false');
        const viewsIcon = document.createElement('span');
        viewsIcon.className = 'community-home-post-footer-icon community-home-post-footer-icon-views';
        viewsIcon.setAttribute('aria-hidden', 'true');
        views.append(viewsIcon);
        const viewTooltip = document.createElement('span');
        viewTooltip.id = `community-post-views-${++generatedViewTooltipId}`;
        viewTooltip.className = 'community-home-post-view-tooltip community-home-post-meta-tooltip';
        viewTooltip.setAttribute('role', 'tooltip');
        viewTooltip.textContent = `${translate('communityPostViews')}：${formattedCount(post.viewCount)}`;
        viewTooltip.hidden = true;
        views.setAttribute('aria-controls', viewTooltip.id);
        views.setAttribute('aria-describedby', viewTooltip.id);
        views.addEventListener('click', () => {
            setPostMetaTooltipOpen(views, views.getAttribute('aria-expanded') !== 'true');
        });
        viewWrap.append(views, viewTooltip);
        secondaryGroup.append(viewWrap);
        const metadataWrap = document.createElement('span');
        metadataWrap.className = 'community-home-post-meta-wrap community-home-post-meta-wrap-dates';
        const metadataStack = document.createElement('div');
        metadataStack.className = 'community-home-post-footer-meta-stack';
        const metadataTriggers = [];
        for (const [labelKey, iconName] of [['communityPostPublished', 'published'], ['communityPostLastEdited', 'edited']]) {
            const icon = document.createElement('button');
            icon.type = 'button';
            icon.className = 'community-home-post-meta-trigger';
            icon.setAttribute('aria-label', translate(labelKey));
            icon.setAttribute('aria-expanded', 'false');
            const iconImage = document.createElement('span');
            iconImage.className = `community-home-post-footer-icon community-home-post-footer-icon-${iconName}`;
            iconImage.setAttribute('aria-hidden', 'true');
            icon.append(iconImage);
            icon.addEventListener('click', () => setPostMetaTooltipOpen(icon, icon.getAttribute('aria-expanded') !== 'true'));
            metadataTriggers.push([icon, labelKey, iconName]);
            metadataStack.append(icon);
        }
        const metadataTooltip = document.createElement('span');
        metadataTooltip.id = `community-post-meta-${++generatedViewTooltipId}`;
        metadataTooltip.className = 'community-home-post-meta-tooltip community-home-post-date-tooltip';
        metadataTooltip.setAttribute('role', 'tooltip');
        metadataTooltip.hidden = true;
        const publishedRow = document.createElement('span');
        publishedRow.className = 'community-home-post-meta-tooltip-row';
        const publishedIcon = document.createElement('span');
        publishedIcon.className = 'community-home-post-footer-icon community-home-post-footer-icon-published';
        publishedIcon.setAttribute('aria-hidden', 'true');
        const publishedText = document.createElement('span');
        publishedText.textContent = translate('communityPostPublished');
        const publishedTime = document.createElement('time');
        publishedTime.dateTime = new Date(post.createdAt).toISOString();
        renderCommunityDateTime(publishedTime, post.createdAt);
        if (!publishedTime.textContent) publishedTime.textContent = '—';
        publishedRow.append(publishedIcon, publishedText, publishedTime);
        const editedRow = document.createElement('span');
        editedRow.className = 'community-home-post-meta-tooltip-row';
        const editedIcon = document.createElement('span');
        editedIcon.className = 'community-home-post-footer-icon community-home-post-footer-icon-edited';
        editedIcon.setAttribute('aria-hidden', 'true');
        const editedText = document.createElement('span');
        editedText.textContent = translate('communityPostLastEdited');
        const editedTime = document.createElement('time');
        const editDate = post.editedAt || post.updatedAt || null;
        const editTimeMs = editDate ? Date.parse(editDate) : NaN;
        const createdTimeMs = Date.parse(post.createdAt);
        const hasEdits = Number.isFinite(editTimeMs) && (!Number.isFinite(createdTimeMs) || editTimeMs > createdTimeMs);
        if (hasEdits) {
            editedTime.dateTime = new Date(editTimeMs).toISOString();
            renderCommunityDateTime(editedTime, editDate);
        } else {
            editedTime.textContent = translate('communityPostNoChanges');
        }
        editedRow.append(editedIcon, editedText, editedTime);
        metadataTooltip.append(publishedRow, editedRow);
        const metadataTooltipId = metadataTooltip.id;
        for (const [trigger] of metadataTriggers) {
            trigger.setAttribute('aria-controls', metadataTooltipId);
            trigger.setAttribute('aria-describedby', metadataTooltipId);
        }
        metadataWrap.append(metadataStack, metadataTooltip);
        secondaryGroup.append(metadataWrap);
        const divider = document.createElement('span');
        divider.className = 'community-home-post-footer-divider';
        divider.setAttribute('aria-hidden', 'true');
        footer.append(primaryGroup, divider, secondaryGroup);
        syncPostFooter(post, article);
        return footer;
    }

    function handleCommentAction(post) {
        if (!post || !post.id) return;
        if (activeDetailPostId === post.id) {
            commentsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
        pendingCommentsFocusPostId = post.id;
        navigateToPost(post.id);
    }

    function renderPostContentWithLinks(container, text) {
        const source = typeof text === 'string' ? text : '';
        const urlPattern = /https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi;
        const trailingPunctuation = /[.,!?;:，。！？；：、）》」』】）》]+$/;
        let cursor = 0;
        for (const match of source.matchAll(urlPattern)) {
            const rawMatch = match[0];
            const trailing = (rawMatch.match(trailingPunctuation) || [''])[0];
            const visibleUrl = rawMatch.slice(0, rawMatch.length - trailing.length);
            const start = match.index;
            if (!visibleUrl) continue;
            let parsedUrl;
            try {
                parsedUrl = new URL(/^www\./i.test(visibleUrl) ? `https://${visibleUrl}` : visibleUrl);
            } catch (_) {
                continue;
            }
            if (!['http:', 'https:'].includes(parsedUrl.protocol)) continue;

            if (start > cursor) container.append(document.createTextNode(source.slice(cursor, start)));
            const link = document.createElement('a');
            link.className = 'community-post-inline-link';
            link.href = parsedUrl.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = visibleUrl;

            const icon = document.createElement('span');
            icon.className = 'community-post-link-icon';
            icon.setAttribute('aria-hidden', 'true');
            const favicon = document.createElement('img');
            favicon.className = 'community-post-link-favicon';
            const faviconUrl = new URL('https://www.google.com/s2/favicons');
            faviconUrl.searchParams.set('domain', parsedUrl.hostname);
            faviconUrl.searchParams.set('sz', '32');
            favicon.src = faviconUrl.href;
            favicon.alt = '';
            favicon.loading = 'lazy';
            favicon.referrerPolicy = 'no-referrer';
            favicon.addEventListener('error', () => {
                icon.hidden = true;
            }, { once: true });
            icon.append(favicon);
            container.append(icon, link);
            if (trailing) container.append(document.createTextNode(trailing));
            cursor = start + rawMatch.length;
        }
        if (cursor < source.length) container.append(document.createTextNode(source.slice(cursor)));
    }

    function createPostCard(post, profileAvatar = null) {
        applyOwnProfileToAuthor(post);
        const article = document.createElement('article');
        article.className = 'community-home-post';
        article.communityPost = post;
        article.id = `community-post-${post.id}`;
        article.dataset.postId = typeof post.id === 'string' ? post.id : '';

        const header = document.createElement('header');
        header.className = 'community-home-post-header';
        const avatar = document.createElement('span');
        avatar.className = 'community-home-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        const handle = typeof post.handle === 'string' && post.handle.trim()
            ? post.handle.trim().replace(/^@+/, '')
            : (typeof post.username === 'string' ? post.username.trim().replace(/^@+/, '') : '');
        const authorName = typeof post.author === 'string' && post.author.trim()
            ? post.author.trim()
            : (handle || translate('communityMember'));
        const username = typeof post.username === 'string' ? post.username.trim().replace(/^@+/, '') : '';
        if (profileAvatar) copyProfileAvatar(avatar, profileAvatar, authorName);
        else setAvatar(avatar, authorName, post.avatarUrl);
        const avatarLink = document.createElement('a');
        avatarLink.className = 'community-home-post-avatar-link';
        if (handle) {
            avatarLink.href = `/community/profile/@${encodeURIComponent(handle)}`;
            avatarLink.setAttribute('aria-label', `${authorName} profile`);
            avatarLink.communityProfileSeed = {
                username,
                handle,
                nickname: authorName !== handle ? authorName : '',
                avatarUrl: post.avatarUrl
            };
        }
        avatarLink.append(avatar);
        const avatarBadgeSlot = createCommunityAvatarBadgeSlot(username);
        if (avatarBadgeSlot) avatarLink.append(avatarBadgeSlot);

        const meta = document.createElement('div');
        meta.className = 'community-home-post-meta';
        const nameRow = document.createElement('div');
        nameRow.className = 'community-home-post-name-row';
        const author = document.createElement('h3');
        author.className = 'community-home-post-author';
        author.textContent = authorName;
        appendNicknameBadges(nameRow, username, { hasSponsorBadge: post.hasSponsorBadge === true });
        nameRow.append(author);
        if (handle) {
            const usernameHandle = document.createElement('span');
            usernameHandle.className = 'community-home-post-username';
            usernameHandle.textContent = `@${handle}`;
            nameRow.append(usernameHandle);
        }
        const time = document.createElement('time');
        const date = new Date(post.createdAt);
        if (Number.isFinite(date.getTime())) time.dateTime = date.toISOString();
        renderCommunityDateTime(time, post.createdAt);
        meta.append(nameRow, time);
        header.append(avatarLink, meta);

        if (typeof post.id === 'string' && post.id) {
            const isOwnPostMenu = sameIdentity(currentViewer, post);
            const actions = document.createElement('div');
            actions.className = 'community-home-post-actions';
            const menuToggle = document.createElement('button');
            menuToggle.className = 'community-home-post-menu-toggle';
            menuToggle.type = 'button';
            menuToggle.setAttribute('aria-label', translate('communityPostOptions'));
            menuToggle.setAttribute('aria-haspopup', 'menu');
            menuToggle.setAttribute('aria-expanded', 'false');
            const menuIcon = document.createElement('img');
            menuIcon.src = '/resource/icon/bootstrap-icons/three-dots-vertical.svg';
            menuIcon.alt = '';
            menuIcon.setAttribute('aria-hidden', 'true');
            menuToggle.append(menuIcon);

            const menu = document.createElement('div');
            menu.className = 'community-home-post-menu';
            menu.setAttribute('role', 'menu');
            menu.setAttribute('aria-label', translate('communityPostOptions'));
            menu.hidden = true;

            let firstMenuItem;
            if (isOwnPostMenu) {
                const visibilityButton = document.createElement('button');
                visibilityButton.className = 'community-home-post-menu-item community-home-post-visibility-toggle';
                visibilityButton.type = 'button';
                visibilityButton.setAttribute('role', 'menuitem');
                const visibilityIcon = document.createElement('span');
                visibilityIcon.className = 'community-home-post-menu-icon community-home-post-visibility-icon';
                visibilityIcon.setAttribute('aria-hidden', 'true');
                const visibilityLabel = document.createElement('span');
                function syncVisibilityAction() {
                    const isHidden = post.isHidden === true;
                    visibilityIcon.classList.toggle('is-unhidden', isHidden);
                    visibilityLabel.textContent = translate(isHidden ? 'communityUnhidePost' : 'communityHidePost');
                }
                visibilityButton.communitySyncVisibilityAction = syncVisibilityAction;
                visibilityButton.append(visibilityIcon, visibilityLabel);
                syncVisibilityAction();
                visibilityButton.addEventListener('click', () => {
                    closeOpenPostMenus(true);
                    openVisibilityConfirmation(post, post.isHidden !== true, syncVisibilityAction, menuToggle);
                });

                const deleteButton = document.createElement('button');
                deleteButton.className = 'community-home-post-menu-item community-home-post-delete';
                deleteButton.type = 'button';
                deleteButton.setAttribute('role', 'menuitem');
                const deleteIcon = document.createElement('span');
                deleteIcon.className = 'community-home-post-menu-icon community-home-post-delete-icon';
                deleteIcon.setAttribute('aria-hidden', 'true');
                const deleteLabel = document.createElement('span');
                deleteLabel.textContent = translate('communityDeletePost');
                deleteButton.append(deleteIcon, deleteLabel);
                deleteButton.addEventListener('click', () => {
                    closeOpenPostMenus();
                    openDeleteConfirmation(post, menuToggle);
                });
                menu.append(visibilityButton, deleteButton);
                firstMenuItem = visibilityButton;
            } else {
                const addFriendButton = document.createElement('button');
                addFriendButton.className = 'community-home-post-menu-item community-home-post-add-friend';
                addFriendButton.type = 'button';
                addFriendButton.setAttribute('role', 'menuitem');
                const addFriendIcon = document.createElement('span');
                addFriendIcon.className = 'community-home-post-menu-icon community-home-post-add-friend-icon';
                addFriendIcon.setAttribute('aria-hidden', 'true');
                const addFriendLabel = document.createElement('span');
                addFriendLabel.className = 'community-home-post-add-friend-label';
                addFriendButton.append(addFriendIcon, addFriendLabel);
                addFriendButton.communitySyncFriendRequestAction = () => syncFriendRequestMenu(addFriendButton, addFriendLabel, post);
                addFriendButton.communitySyncFriendRequestAction();
                addFriendButton.addEventListener('click', () => ['accepted', 'outgoing_pending'].includes(friendRequestStatusFor(post))
                    ? removeFriend(post, menuToggle)
                    : sendFriendRequest(post, addFriendButton, addFriendLabel, menuToggle));
                menu.append(addFriendButton);
                firstMenuItem = addFriendButton;
            }
            menuToggle.addEventListener('click', () => {
                const shouldOpen = menuToggle.getAttribute('aria-expanded') !== 'true';
                closeOpenPostMenus();
                if (!shouldOpen) return;
                const pendingClose = postMenuCloseTimers.get(menu);
                if (pendingClose !== undefined) window.clearTimeout(pendingClose);
                postMenuCloseTimers.delete(menu);
                menu.hidden = false;
                menu.inert = false;
                window.requestAnimationFrame(() => {
                    if (!menu.hidden && menuToggle.getAttribute('aria-expanded') === 'true') menu.classList.add('is-visible');
                });
                menuToggle.setAttribute('aria-expanded', 'true');
                if (firstMenuItem.disabled) menuToggle.focus({ preventScroll: true });
                else firstMenuItem.focus({ preventScroll: true });
            });
            actions.append(menuToggle, menu);
            header.append(actions);
        }

        const content = document.createElement('p');
        content.className = 'community-home-post-content';
        if (post.id) {
            content.classList.add('community-home-post-open');
            content.setAttribute('role', 'link');
            content.tabIndex = 0;
            content.dataset.postId = post.id;
        }
        renderPostContentWithLinks(content, post.content);
        const actionStatus = document.createElement('p');
        actionStatus.className = 'community-home-post-action-status';
        actionStatus.setAttribute('role', 'status');
        actionStatus.setAttribute('aria-live', 'polite');
        actionStatus.hidden = true;
        article.append(header, content, createPostFooter(post, article), actionStatus);
        syncPostFooter(post, article);
        return article;
    }

    function renderPosts() {
        if (postViewObserver) postViewObserver.disconnect();
        for (const timer of pendingViewTimers.values()) window.clearTimeout(timer);
        pendingViewTimers.clear();
        postsElement.replaceChildren();
        postDetailContent.replaceChildren();
        const detailPost = activeDetailPostId ? findPostById(activeDetailPostId) : null;
        const detailMode = Boolean(activeDetailPostId);
        document.documentElement.classList.toggle('community-post-detail-mode', detailMode);
        postDetailView.hidden = !detailMode;
        commentsSection.hidden = !detailMode || !detailPost;
        postDetailView.setAttribute('aria-busy', String(detailMode && !detailPost));
        if (detailMode) {
            if (detailPost) {
                postDetailStatus.hidden = true;
                postDetailStatus.textContent = '';
                postDetailContent.append(createPostCard(detailPost));
                renderCommentsPanel(detailPost, commentsPanel);
                const commentsState = interactionState(detailPost);
                if (!commentsState.commentsLoaded && !commentsState.commentsLoading) loadPostComments(detailPost, commentsPanel);
            } else {
                postDetailStatus.hidden = false;
                postDetailStatus.textContent = translate(postDetailStatusKey || 'communityLoadingPosts');
            }
            postsElement.setAttribute('aria-busy', String(isLoading));
            observePostViews();
            return;
        }
        postDetailStatus.hidden = true;
        postDetailStatus.textContent = '';
        if (!posts.length && hasLoaded) {
            const empty = document.createElement('div');
            empty.className = 'community-home-empty';
            const heading = document.createElement('h3');
            heading.textContent = translate('communityEmptyPosts');
            const description = document.createElement('p');
            description.textContent = translate('communityEmptyDescription');
            empty.append(heading, description);
            postsElement.append(empty);
        } else {
            for (const post of posts) postsElement.append(createPostCard(post));
        }
        if (requestedPostListMode() === 'collection' && nextCursor) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'community-home-load-more';
            more.textContent = translate('communityLoadMoreAction');
            more.addEventListener('click', () => { void loadPosts({ append: true }); });
            postsElement.append(more);
        }
        postsElement.setAttribute('aria-busy', String(isLoading));
        observePostViews();
    }

    async function readResponse(response) {
        let data = {};
        try { data = await response.json(); } catch (_) {}
        if (!response.ok || !data || data.success !== true) {
            const error = new Error('Community posts request failed');
            error.status = response.status;
            error.registrationRequired = Boolean(data && data.registrationRequired);
            error.code = typeof data?.code === 'string' ? data.code : null;
            throw error;
        }
        return data;
    }

    function reusePostObject(incoming) {
        if (!incoming || typeof incoming !== 'object' || !incoming.id) return incoming;
        applyOwnProfileToAuthor(incoming);
        const friendStatusOverride = friendRequestOverrides.get(friendRequestKey(incoming));
        if (friendStatusOverride) incoming.friendRequestStatus = friendStatusOverride;
        const existing = findPostById(incoming.id);
        const post = existing ? Object.assign(existing, incoming) : incoming;
        if (friendStatusOverride) post.friendRequestStatus = friendStatusOverride;
        return post;
    }

    function renderProfilePosts(options = {}) {
        const list = profileViewActive && mainContent.querySelector('.community-profile-posts');
        if (!list) return;
        const status = mainContent.querySelector('.community-profile-posts-status');
        const more = mainContent.querySelector('.community-profile-posts-more');
        const profileAvatar = mainContent.querySelector('.community-profile-avatar');
        ensureProfileAvatarFromPosts(profileAvatar);
        const existingCards = options.recreate ? new Map() : new Map(Array.from(list.querySelectorAll('.community-home-post')).map(card => [card.dataset.postId, card]));
        const cards = profilePosts.map(post => {
            const card = existingCards.get(post.id) || createPostCard(post, profileAvatar);
            const avatar = card.querySelector('.community-home-avatar');
            const author = card.querySelector('.community-home-post-author');
            if (avatar && profileAvatar) copyProfileAvatar(avatar, profileAvatar, author && author.textContent);
            syncPostFooter(post, card);
            card.querySelector('.community-home-post-visibility-toggle')?.communitySyncVisibilityAction?.();
            return card;
        });
        list.replaceChildren(...cards);
        list.setAttribute('aria-busy', String(profilePostsLoading));
        const message = profilePostsStatusKey || (profilePostsLoaded && !profilePosts.length ? 'communityEmptyPosts' : null);
        status.hidden = !message;
        status.textContent = message ? translate(message) : '';
        more.hidden = !profilePostsStatusKey && !profilePostsCursor;
        more.disabled = profilePostsLoading;
        more.textContent = translate(profilePostsStatusKey ? 'communityPostRetryComments' : 'communityLoadMoreAction');
        const autoLoad = !more.hidden && !profilePostsStatusKey && typeof window.IntersectionObserver === 'function';
        more.classList.toggle('is-auto-load', autoLoad);
        more.setAttribute('aria-hidden', String(autoLoad));
        more.tabIndex = autoLoad ? -1 : 0;
        if (profilePostsObserver) profilePostsObserver.disconnect();
        if (autoLoad) {
            profilePostsObserver = new window.IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) loadProfilePosts({ append: true });
            }, { rootMargin: '200px' });
            profilePostsObserver.observe(more);
        }
        observePostViews();
    }

    function startProfilePosts(username) {
        profilePostsSequence += 1;
        if (profilePostsObserver) profilePostsObserver.disconnect();
        profilePostsUsername = username;
        profilePosts = [];
        profilePostsCursor = null;
        profilePostsLoaded = false;
        profilePostsLoading = false;
        profilePostsStatusKey = null;
        renderProfilePosts();
        loadProfilePosts({ append: false });
    }

    async function loadProfilePosts(options) {
        const append = Boolean(options && options.append);
        if (profilePostsLoading || !profilePostsUsername || (append && !profilePostsCursor)) return;
        const requestSequence = profilePostsSequence;
        const username = profilePostsUsername;
        profilePostsLoading = true;
        profilePostsStatusKey = null;
        renderProfilePosts();
        try {
            const url = new URL(endpoint, window.location.origin);
            url.searchParams.set('limit', String(pageSize));
            url.searchParams.set('author', username);
            if (append) url.searchParams.set('cursor', profilePostsCursor);
            const response = await fetch(url.toString(), {
                method: 'GET', credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' }
            });
            const data = await readResponse(response);
            if (requestSequence !== profilePostsSequence) return;
            const normalizedUsername = username.normalize('NFKC').toLocaleLowerCase();
            const incoming = (Array.isArray(data.posts) ? data.posts : [])
                .filter(post => post && typeof post.handle === 'string' && post.handle.normalize('NFKC').toLocaleLowerCase() === normalizedUsername)
                .map(reusePostObject);
            const existingIds = new Set(append ? profilePosts.map(post => post.id) : []);
            const distinct = incoming.filter(post => {
                if (existingIds.has(post.id)) return false;
                existingIds.add(post.id);
                return true;
            });
            profilePosts = append ? profilePosts.concat(distinct) : distinct;
            profilePostsCursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
            profilePostsLoaded = true;
            if (data.viewer && typeof data.viewer === 'object') {
                adoptViewer(data.viewer);
                renderViewer();
            }
        } catch (error) {
            if (requestSequence !== profilePostsSequence) return;
            if (redirectToCommunityConnectionIfRequired(error)) return;
            profilePostsStatusKey = errorMessageKey(error, 'load');
        } finally {
            if (requestSequence === profilePostsSequence) {
                profilePostsLoading = false;
                renderProfilePosts();
                if (pendingScrollRestores.has(currentScrollRestoreKey())) restoreHistoryEntryScroll();
            }
        }
    }

    function postInteractionErrorKey(error, fallback) {
        if (error && error.status === 401) return 'communitySessionExpired';
        if (error && error.registrationRequired === true) return 'communityRegistrationRequired';
        return fallback;
    }

    function errorMessageKey(error, action) {
        if (error && error.status === 401) return 'communitySessionExpired';
        if (error && error.registrationRequired === true) return 'communityRegistrationRequired';
        if (error && error.status === 429) return 'communityPostRateLimit';
        if (error && error.status === 400 && action === 'publish') return 'communityPostTooLong';
        if (action === 'delete') return 'communityDeletePostError';
        if (action === 'visibility') return 'communityPostVisibilityError';
        return action === 'load' ? 'communityFeedLoadError' : 'communityPostPublishError';
    }

    async function setPostVisibility(post, nextIsHidden, button, syncVisibilityAction) {
        if (!currentViewer || currentViewer.username !== post.username || !post.id) {
            if (visibilityConfirmationModal.classList.contains('open')) setVisibilityConfirmationStatus('communityPostVisibilityError');
            return false;
        }
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        try {
            const response = await fetch(`${endpoint}/${encodeURIComponent(post.id)}`, {
                method: 'PATCH',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ isHidden: nextIsHidden })
            });
            const result = await readResponse(response);
            if (typeof result.isHidden !== 'boolean') throw new Error('Community visibility response is invalid');
            post.isHidden = result.isHidden;
            syncVisibilityAction();
            setPostsStatus(null);
            return true;
        } catch (error) {
            const messageKey = errorMessageKey(error, 'visibility');
            if (visibilityConfirmationModal.classList.contains('open')) setVisibilityConfirmationStatus(messageKey);
            else setPostsStatus(messageKey);
            return false;
        } finally {
            button.disabled = false;
            button.removeAttribute('aria-busy');
        }
    }

    async function deletePost(post) {
        if (!currentViewer || currentViewer.username !== post.username || !post.id) {
            setDeleteConfirmationStatus('communityDeletePostError');
            return false;
        }
        try {
            const response = await fetch(`${endpoint}/${encodeURIComponent(post.id)}`, {
                method: 'DELETE',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json' }
            });
            await readResponse(response);
            posts = posts.filter(item => item.id !== post.id);
            profilePosts = profilePosts.filter(item => item.id !== post.id);
            if (detailOnlyPost && detailOnlyPost.id === post.id) detailOnlyPost = null;
            locallyPublishedPosts.delete(post.id);
            interactionStates.delete(post.id);
            requestedViewPostIds.delete(post.id);
            const deletedFromDetail = activeDetailPostId === post.id;
            const detailFromProfile = Boolean(deletedFromDetail && window.history.state && window.history.state.communityDetailFromProfile);
            if (deletedFromDetail) {
                detailLoadSequence += 1;
                activeDetailPostId = null;
                postDetailStatusKey = null;
                if (detailFromProfile) {
                    window.history.back();
                } else {
                    const returnUrl = new URL(window.location.href);
                    returnUrl.searchParams.delete('post');
                    window.history.replaceState(
                        historyStateWith({ communityView: 'feed', communityDetailPostId: null }),
                        '',
                        `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`
                    );
                }
            }
            setPostsStatus(null);
            if (profileViewActive) {
                const feedCard = Array.from(postsElement.querySelectorAll('.community-home-post')).find(card => card.dataset.postId === post.id);
                if (feedCard) feedCard.remove();
                if (!posts.length && hasLoaded) feedNeedsRenderAfterProfileDetail = true;
                renderProfilePosts();
            } else {
                renderPosts();
            }
            if (deletedFromDetail && !detailFromProfile) restoreFeedScrollPosition();
            return true;
        } catch (error) {
            setDeleteConfirmationStatus(errorMessageKey(error, 'delete'));
            return false;
        }
    }

    function requestedPostListMode() {
        const url = new URL(window.location.href);
        if (!['/community', '/community.html'].includes(url.pathname)) return null;
        const tab = url.searchParams.get('tab');
        if (tab === 'collection') return 'collection';
        if (communityTabFromLocation() === 'feed') return 'feed';
        return null;
    }

    async function loadPosts(options) {
        const settings = options || {};
        const append = settings.append === true;
        const requestMode = requestedPostListMode();
        if (!requestMode) return;
        if (isLoading || (append && !nextCursor)) return;

        isLoading = true;
        if (!append) {
            setPostsStatus('communityLoadingPosts');
        }
        postsElement.setAttribute('aria-busy', 'true');

        try {
            const url = new URL(endpoint, window.location.origin);
            url.searchParams.set('limit', String(pageSize));
            if (requestMode === 'collection') url.searchParams.set('saved', 'true');
            if (append && nextCursor) url.searchParams.set('cursor', nextCursor);
            const response = await fetch(url.toString(), {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json' }
            });
            const data = await readResponse(response);
            if (loadedPostMode !== requestMode) return;
            const incomingPosts = Array.isArray(data.posts) ? data.posts.map(reusePostObject) : [];
            if (append) {
                const existingIds = new Set(posts.map(post => post.id));
                posts = posts.concat(incomingPosts.filter(post => !existingIds.has(post.id)));
            } else {
                const incomingIds = new Set(incomingPosts.map(post => post.id));
                for (const id of incomingIds) locallyPublishedPosts.delete(id);
                const localPosts = requestMode === 'feed' ? Array.from(locallyPublishedPosts.values()).reverse() : [];
                const localIds = new Set(localPosts.map(post => post.id));
                posts = localPosts.concat(incomingPosts.filter(post => !localIds.has(post.id)));
            }
            registrationRequired = false;
            hasLoaded = true;
            textarea.disabled = false;
            updateComposer();
            if (data.viewer && typeof data.viewer === 'object') adoptViewer(data.viewer);
            nextCursor = typeof data.nextCursor === 'string' ? data.nextCursor : null;
            renderViewer();
            setPostsStatus(null);
            renderPosts();
        } catch (error) {
            if (loadedPostMode !== requestMode) return;
            if (redirectToCommunityConnectionIfRequired(error)) return;
            registrationRequired = Boolean(error && error.registrationRequired === true);
            textarea.disabled = registrationRequired;
            updateComposer();
            setPostsStatus(errorMessageKey(error, 'load'));
            if (!posts.length) renderPosts();
        } finally {
            isLoading = false;
            postsElement.setAttribute('aria-busy', 'false');
            if (profileFeedScrollRestorePending && !profileViewActive && communityTabFromLocation() === 'feed') {
                profileFeedScrollRestorePending = false;
                restoreFeedScrollPosition(profileFeedScrollPosition);
                profileFeedScrollPosition = null;
            }
            if (pendingScrollRestores.has(currentScrollRestoreKey())) restoreHistoryEntryScroll();
            if (requestMode !== requestedPostListMode() && requestedPostListMode()) ensureFeedLoaded();
        }
    }

    function historyStateWith(values) {
        const state = window.history.state;
        return { ...(state && typeof state === 'object' ? state : {}), ...values };
    }

    function captureFeedScrollPosition() {
        return {
            windowX: window.scrollX || 0,
            windowY: window.scrollY || 0,
            mainContentScrollTop: mainContent ? mainContent.scrollTop : 0
        };
    }

    function scrollToPageTop() {
        if (mainContent) mainContent.scrollTop = 0;
        window.scrollTo(0, 0);
    }

    function newScrollEntryId() {
        return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    function replaceCurrentScrollState(values) {
        try {
            window.history.replaceState(historyStateWith(values), '', window.location.href);
            return true;
        } catch (_) { return false; }
    }

    function trackActiveScrollEntry() {
        const state = window.history.state || {};
        activeScrollEntryId = state.communityScrollEntryId || null;
        activeScrollEntryEpoch = state.communityScrollEntryEpoch || '0';
    }

    function scrollFallbackKey(id) {
        return `community-scroll-entry:${id}`;
    }

    function clearScrollFallback(id) {
        if (!id) return;
        try { window.sessionStorage?.removeItem(scrollFallbackKey(id)); } catch (_) {}
    }

    function readScrollFallback(id) {
        if (!id) return null;
        try {
            const saved = JSON.parse(window.sessionStorage?.getItem(scrollFallbackKey(id)) || 'null');
            return saved && saved.epoch === scrollEpoch && validScrollPosition(saved.position) ? saved.position : null;
        } catch (_) { return null; }
    }

    function saveActiveScrollFallback() {
        if (!activeScrollEntryId || activeScrollEntryEpoch !== scrollEpoch || readScrollEpoch() !== scrollEpoch
            || pendingScrollRestores.has(`${activeScrollEntryId}|${window.location.href}`)) return;
        try {
            window.sessionStorage?.setItem(scrollFallbackKey(activeScrollEntryId), JSON.stringify({
                epoch: scrollEpoch, position: captureFeedScrollPosition()
            }));
        } catch (_) {}
    }

    // A profile's parent-feed epoch is deliberately not its own entry epoch.
    // Upgrading the current entry on reload must not upgrade that old parent.
    function initializeScrollEntry() {
        const state = window.history.state || {};
        const existingVersion = state.communityScrollEntryEpoch != null || isHistoryNavigation();
        const entryEpoch = !isReloadNavigation() && existingVersion
            ? (state.communityScrollEntryEpoch || '0') : scrollEpoch;
        replaceCurrentScrollState({
            communityScrollEntryId: state.communityScrollEntryId || newScrollEntryId(),
            communityScrollEntryEpoch: entryEpoch
        });
    }

    function currentScrollRestoreKey() {
        const state = window.history.state || {};
        return `${state.communityScrollEntryId || 'legacy'}|${window.location.href}`;
    }

    function isCurrentScrollEntryStale() {
        return ((window.history.state && window.history.state.communityScrollEntryEpoch) || '0') !== scrollEpoch;
    }

    function isCurrentHome() {
        return isCommunityProfilePath(window.location.pathname)
            || (['/community', '/community.html'].includes(window.location.pathname) && !postIdFromLocation());
    }

    function validScrollPosition(position) {
        return position && Number.isFinite(position.windowX) && Number.isFinite(position.windowY)
            && Number.isFinite(position.mainContentScrollTop);
    }

    function runPendingScrollRestore(key) {
        const task = pendingScrollRestores.get(key);
        if (!task) return;
        window.requestAnimationFrame(() => {
            // Keep an unprocessed task for its entry if navigation wins the race.
            if (pendingScrollRestores.get(key) !== task || currentScrollRestoreKey() !== key || scrollEpoch !== task.epoch) return;
            const loading = document.getElementById('loadingScreen');
            if (loading && loading.style.display !== 'none') return;
            const needsContent = task.position.windowX || task.position.windowY || task.position.mainContentScrollTop;
            if (needsContent && (profileViewActive ? profilePostsLoading : isLoading || postDetailStatusKey === 'communityLoadingPosts')) return;
            if (mainContent) mainContent.scrollTop = task.position.mainContentScrollTop;
            window.scrollTo(task.position.windowX, task.position.windowY);
            pendingScrollRestores.delete(key);
            if (task.reset) {
                const id = window.history.state?.communityScrollEntryId || newScrollEntryId();
                if (replaceCurrentScrollState({
                    communityScrollEntryId: id,
                    communityScrollEntryEpoch: scrollEpoch,
                    communityEntryScrollPosition: null,
                    communityEntryScrollEpoch: null
                })) {
                    clearScrollFallback(id);
                    trackActiveScrollEntry();
                }
            } else if (task.fallbackId && replaceCurrentScrollState({
                communityEntryScrollPosition: task.position,
                communityEntryScrollEpoch: scrollEpoch
            })) {
                clearScrollFallback(task.fallbackId);
            }
        });
    }

    function queueScrollRestore(position, reset = false, fallbackId = null) {
        if (!validScrollPosition(position)) return;
        const key = currentScrollRestoreKey();
        pendingScrollRestores.set(key, { position, reset, fallbackId, epoch: scrollEpoch });
        runPendingScrollRestore(key);
    }

    function movePendingScrollRestore(previousKey) {
        const key = currentScrollRestoreKey();
        const task = pendingScrollRestores.get(previousKey);
        if (!task || previousKey === key) return;
        pendingScrollRestores.delete(previousKey);
        pendingScrollRestores.set(key, task);
        if (task.epoch === scrollEpoch) runPendingScrollRestore(key);
        else restoreHistoryEntryScroll();
    }

    function restoreHistoryEntryScroll() {
        const state = window.history.state || {};
        if (isCurrentScrollEntryStale()) {
            if (isCurrentHome()) queueScrollRestore(topScrollPosition(), true);
            return;
        }
        const key = currentScrollRestoreKey();
        const pending = pendingScrollRestores.get(key);
        const fallback = readScrollFallback(state.communityScrollEntryId);
        if (pending && pending.epoch === scrollEpoch) {
            runPendingScrollRestore(key);
        } else if (fallback) {
            queueScrollRestore(fallback, false, state.communityScrollEntryId);
        } else if (state.communityEntryScrollEpoch === scrollEpoch && validScrollPosition(state.communityEntryScrollPosition)) {
            queueScrollRestore(state.communityEntryScrollPosition);
        }
    }

    function scrollPositionForNavigation() {
        const pending = pendingScrollRestores.get(currentScrollRestoreKey());
        if (isCurrentScrollEntryStale()) return topScrollPosition();
        if (pending && pending.epoch === scrollEpoch) return pending.position;
        return captureFeedScrollPosition();
    }

    function rememberCurrentScroll() {
        const state = window.history.state || {};
        if (isCurrentScrollEntryStale() || pendingScrollRestores.has(currentScrollRestoreKey())) return;
        const id = state.communityScrollEntryId || newScrollEntryId();
        if (replaceCurrentScrollState({
            communityScrollEntryId: id,
            communityScrollEntryEpoch: scrollEpoch,
            communityEntryScrollPosition: captureFeedScrollPosition(),
            communityEntryScrollEpoch: scrollEpoch
        })) clearScrollFallback(id);
    }

    function newScrollEntryState() {
        return {
            communityScrollEntryId: newScrollEntryId(),
            communityScrollEntryEpoch: scrollEpoch,
            communityEntryScrollPosition: null,
            communityEntryScrollEpoch: null
        };
    }

    function stateForNewScrollEntry(values) {
        return historyStateWith({ ...values, ...newScrollEntryState() });
    }

    function restoreFeedScrollPosition(savedPosition = feedScrollPosition) {
        if (!savedPosition) return;
        queueScrollRestore(savedPosition);
    }

    function focusPostContent(postId) {
        if (!postId) return;
        window.requestAnimationFrame(() => {
            const link = [...postsElement.querySelectorAll('.community-home-post-open')]
                .find(item => item.closest('.community-home-post')?.dataset.postId === postId);
            link?.focus({ preventScroll: true });
        });
    }

    function showUpdatesView(focusPostId = null) {
        detailLoadSequence += 1;
        activeDetailPostId = null;
        postDetailStatusKey = null;
        renderPosts();
        focusPostContent(focusPostId);
        restoreFeedScrollPosition();
    }

    function communityTabFromLocation() {
        const currentUrl = new URL(window.location.href);
        const requestedTab = currentUrl.searchParams.get('tab');
        if (['event', 'collection', 'activity'].includes(requestedTab)) return 'sidebar';
        if (requestedTab && Array.from(document.querySelectorAll('.community-home-bottom-nav-item[data-community-tab]'))
            .some(link => link.dataset.communityTab === requestedTab)) return requestedTab;
        if (requestedTab === 'notification') return 'notification';
        if (requestedTab === 'friend' || requestedTab === 'friends') return 'friend';
        if (requestedTab === 'group' || requestedTab === 'groups') return 'group';
        if (requestedTab === 'search') return 'search';
        return 'feed';
    }

    function safeCommunityPushDiagnostic(code) {
        if (typeof code !== 'string') return '';
        const parts = code.split(':');
        if (parts.length > 2 || !communityPushStages.has(parts[0])) return '';
        if (parts.length === 2 && parts[1] !== 'Waiting' && !communityPushErrorNames.has(parts[1])
            && !(parts[1].length === 8 && /^HTTP_[1-5][0-9]{2}$/.test(parts[1]))) return '';
        return code;
    }

    function renderCommunityNotificationPermissionFeedback() {
        if (!communityNotificationPermissionStatus) return;
        communityNotificationPermissionStatus.textContent = communityPushFeedbackKey
            ? `${translate(communityPushFeedbackKey)}${communityPushDiagnosticCode ? ` (Diagnostic: ${communityPushDiagnosticCode})` : ''}`
            : '';
        communityNotificationPermissionStatus.hidden = !communityPushFeedbackKey;
    }

    function setCommunityNotificationPermissionFeedback(messageKey, diagnosticCode = '') {
        communityPushFeedbackKey = messageKey;
        communityPushDiagnosticCode = safeCommunityPushDiagnostic(diagnosticCode);
        renderCommunityNotificationPermissionFeedback();
    }

    function communityPushStageChanged(event) {
        const stage = event?.stage;
        if (typeof stage !== 'string' || !communityPushStages.has(stage)) return;
        if (event.state === 'waiting') {
            setCommunityNotificationPermissionFeedback('communityNotificationPushSetupWaiting', `${stage}:Waiting`);
        } else if (event.state === 'started' && communityPushFeedbackKey === 'communityNotificationPushSetupWaiting') {
            setCommunityNotificationPermissionFeedback('communityNotificationPushSetupInProgress');
        } else return;
        syncCommunityNotificationPermissionPrompt();
    }

    function syncCommunityNotificationPermissionPrompt() {
        if (!communityNotificationPermissionPrompt) return;
        const notificationApi = window.Notification;
        const permission = notificationApi?.permission;
        if (permission !== 'granted' && ['saved', 'checking'].includes(communityPushSubscriptionSyncState)) {
            // A permission reset can invalidate the browser's old subscription.
            communityPushSubscriptionGeneration += 1;
            communityPushSubscriptionSyncState = 'unknown';
        }
        if (permission === 'granted' && communityPushSubscriptionSyncState === 'saved') {
            communityNotificationPermissionPrompt.hidden = true;
            setCommunityNotificationPermissionFeedback(null);
            return;
        }
        try {
            const storedUntil = window.localStorage?.getItem(communityNotificationPermissionSnoozeKey);
            if (storedUntil !== null && storedUntil !== undefined) {
                const parsed = Number(storedUntil);
                if (Number.isFinite(parsed) && parsed > Date.now()) communityNotificationSnoozedUntil = parsed;
                else {
                    window.localStorage?.removeItem(communityNotificationPermissionSnoozeKey);
                    communityNotificationSnoozedUntil = 0;
                }
            }
        } catch (_) { /* Use the in-memory snooze if storage is unavailable. */ }
        if (communityNotificationSnoozedUntil > Date.now()) {
            communityNotificationPermissionPrompt.hidden = true;
            return;
        }
        if (communityPushSubscribeInFlight) {
            communityNotificationPermissionPrompt.hidden = false;
            return;
        }
        if (permission === 'granted' && communityPushSubscriptionSyncState === 'unknown') {
            const pushClient = window.CommunityWebPush;
            if (typeof pushClient?.syncExistingSubscription !== 'function') {
                communityPushSubscriptionSyncState = 'missing';
            } else {
                communityPushSubscriptionSyncState = 'checking';
                communityNotificationPermissionPrompt.hidden = true;
                const generation = ++communityPushSubscriptionGeneration;
                const isCurrent = () => generation === communityPushSubscriptionGeneration
                    && communityPushSubscriptionSyncState === 'checking';
                Promise.resolve()
                    .then(() => isCurrent() ? pushClient.syncExistingSubscription({
                        onStage: event => {
                            if (!isCurrent()) return;
                            communityPushStageChanged(event);
                        }
                    }) : false)
                    .then(saved => {
                        if (!isCurrent()) return;
                        communityPushSubscriptionSyncState = saved ? 'saved' : 'missing';
                        // A missing subscription is not an error, even after a slow check.
                        setCommunityNotificationPermissionFeedback(null);
                        syncCommunityNotificationPermissionPrompt();
                    })
                    .catch(error => {
                        if (!isCurrent()) return;
                        communityPushSubscriptionSyncState = 'missing';
                        const diagnostic = safeCommunityPushDiagnostic(error?.diagnosticCode) || 'subscription_check:Error';
                        setCommunityNotificationPermissionFeedback('communityNotificationLoadError', diagnostic);
                        syncCommunityNotificationPermissionPrompt();
                    });
                return;
            }
        }
        if (permission === 'granted' && communityPushSubscriptionSyncState === 'checking') {
            communityNotificationPermissionPrompt.hidden = !communityPushFeedbackKey;
            return;
        }
        communityNotificationPermissionPrompt.hidden = false;
        // Navigation and rerenders must not erase a previous diagnostic.
        if (!communityPushFeedbackKey && (!notificationApi || typeof notificationApi.requestPermission !== 'function')) {
            setCommunityNotificationPermissionFeedback('communityNotificationPermissionUnsupported');
        } else if (!communityPushFeedbackKey && permission === 'denied') {
            setCommunityNotificationPermissionFeedback('communityNotificationPermissionBlocked');
        }
    }

    function closeCommunityNotificationPermissionPrompt() {
        if (!communityNotificationPermissionPrompt) return;
        communityNotificationSnoozedUntil = Date.now() + communityNotificationPermissionSnoozeDuration;
        try {
            window.localStorage?.setItem(communityNotificationPermissionSnoozeKey, String(communityNotificationSnoozedUntil));
        } catch (_) { /* Keep the card closed for this page when storage is unavailable. */ }
        communityPushSubscriptionGeneration += 1;
        communityPushFeedbackGeneration += 1;
        if (communityPushSubscriptionSyncState === 'checking') communityPushSubscriptionSyncState = 'unknown';
        communityNotificationPermissionPrompt.hidden = true;
        setCommunityNotificationPermissionFeedback(null);
    }

    async function requestCommunityNotificationPermission() {
        if (!communityNotificationPermissionPrompt || communityPushSubscribeInFlight) return;
        // Invalidate the older background check before starting the explicit request.
        communityPushSubscriptionGeneration += 1;
        const feedbackGeneration = ++communityPushFeedbackGeneration;
        communityPushSubscriptionSyncState = 'missing';
        setCommunityNotificationPermissionFeedback(null);
        const notificationApi = window.Notification;
        const pushClient = window.CommunityWebPush;
        if (!notificationApi || typeof notificationApi.requestPermission !== 'function'
            || typeof pushClient?.subscribe !== 'function') {
            setCommunityNotificationPermissionFeedback('communityNotificationPermissionUnsupported');
            return;
        }
        communityPushSubscribeInFlight = true;
        if (communityNotificationPermissionAllow) communityNotificationPermissionAllow.disabled = true;
        setCommunityNotificationPermissionFeedback('communityNotificationPushSetupInProgress');
        const attempt = {};
        communityPushActiveAttempt = attempt;
        try {
            // Call directly in the click flow so the browser can request permission.
            await pushClient.subscribe({
                onStage: event => {
                    if (communityPushActiveAttempt !== attempt) return;
                    if (communityPushSubscribeInFlight && feedbackGeneration === communityPushFeedbackGeneration) {
                        communityPushStageChanged(event);
                    }
                }
            });
            communityPushSubscriptionSyncState = 'saved';
            setCommunityNotificationPermissionFeedback(null);
        } catch (error) {
            const feedbackKey = [
                'communityNotificationPermissionUnsupported',
                'communityNotificationPermissionBlocked',
                'communityNotificationLoadError'
            ].includes(error?.feedbackKey)
                ? error.feedbackKey
                : 'communityNotificationLoadError';
            communityPushSubscriptionSyncState = 'missing';
            const safeDiagnostic = safeCommunityPushDiagnostic(error?.diagnosticCode);
            if (feedbackGeneration === communityPushFeedbackGeneration) {
                setCommunityNotificationPermissionFeedback(feedbackKey,
                    safeDiagnostic || 'subscription_setup:Error');
            }
        } finally {
            communityPushSubscribeInFlight = false;
            communityPushActiveAttempt = null;
            if (communityNotificationPermissionAllow) communityNotificationPermissionAllow.disabled = false;
            syncCommunityNotificationPermissionPrompt();
        }
    }

    function updateCommunityBottomNavUnderline(activeLink) {
        if (!communityBottomNavInner) return;
        const selectedLink = activeLink === undefined
            ? communityBottomTabLinks.find(link => link.getAttribute('aria-current') === 'page')
            : activeLink;
        const desktopFinePointer = typeof window.matchMedia === 'function'
            && window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)').matches;
        if (!desktopFinePointer || !selectedLink || getComputedStyle(selectedLink).display === 'none') {
            communityBottomNavInner.classList.remove('has-community-nav-underline');
            return;
        }
        const navBounds = communityBottomNavInner.getBoundingClientRect();
        const linkBounds = selectedLink.getBoundingClientRect();
        if (!navBounds.width || !linkBounds.width) {
            communityBottomNavInner.classList.remove('has-community-nav-underline');
            return;
        }
        communityBottomNavInner.style.setProperty('--community-nav-underline-x', `${linkBounds.left - navBounds.left}px`);
        communityBottomNavInner.style.setProperty('--community-nav-underline-width', `${linkBounds.width}px`);
        communityBottomNavInner.classList.add('has-community-nav-underline');
    }

    window.addEventListener('resize', () => updateCommunityBottomNavUnderline(), { passive: true });

    function setCommunityBottomTabCurrent(tab) {
        let selectedLink = null;
        for (const link of communityBottomTabLinks) {
            if (link.dataset.communityTab === tab) {
                link.setAttribute('aria-current', 'page');
                selectedLink = link;
            }
            else link.removeAttribute('aria-current');
        }
        if (mainContent) mainContent.dataset.communityTab = tab;
        updateCommunityBottomNavUnderline(selectedLink);
    }

    function communityFriendOptionFromLocation() {
        const url = new URL(window.location.href);
        if (url.searchParams.get('tab') !== 'friend') return '';
        const option = url.searchParams.get('option');
        return communityFriendOptionLinks.some(link => link.dataset.communityFriendOption === option) ? option : 'friend';
    }

    function setCommunityFriendOptionCurrent(option) {
        for (const link of communityFriendOptionLinks) {
            if (link.dataset.communityFriendOption === option) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
    }

    function syncCommunityTabViewWithLocation() {
        if (profileViewActive || isCommunityProfilePath(window.location.pathname)) return communityTabFromLocation();
        const activeTab = communityTabFromLocation();
        const currentUrl = new URL(window.location.href);
        const requestedSidebarView = activeTab === 'sidebar' ? currentUrl.searchParams.get('tab') : '';
        const homeLayout = mainContent?.querySelector('.community-home-layout');
        if (homeLayout) {
            homeLayout.classList.toggle('community-home-layout-secondary-tab', activeTab === 'friend' || activeTab === 'group');
            if (requestedSidebarView) homeLayout.dataset.communitySidebarView = requestedSidebarView;
            else delete homeLayout.dataset.communitySidebarView;
        }
        for (const link of document.querySelectorAll('.community-home-sidebar-link[data-community-sidebar-view]')) {
            if (link.dataset.communitySidebarView === requestedSidebarView) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        if (communityFeedPage) communityFeedPage.hidden = activeTab !== 'feed' && requestedSidebarView !== 'collection';
        if (communityFriendTabPage) communityFriendTabPage.hidden = activeTab !== 'friend';
        if (communityGroupTabPage) communityGroupTabPage.hidden = activeTab !== 'group';
        if (communityNotificationPage) communityNotificationPage.hidden = activeTab !== 'notification';
        if (communitySearchTabPage) communitySearchTabPage.hidden = activeTab !== 'search';
        const selectedFriendOption = activeTab === 'friend' ? communityFriendOptionFromLocation() : '';
        setCommunityFriendOptionCurrent(selectedFriendOption);
        if (communityFriendListPanel) communityFriendListPanel.hidden = activeTab !== 'friend';
        if (communityFriendRequestsPanel) communityFriendRequestsPanel.hidden = selectedFriendOption !== 'request';
        if (communityFriendSearchPanel) communityFriendSearchPanel.hidden = selectedFriendOption !== 'search';
        communityNotificationButton?.classList.toggle('is-active', activeTab === 'notification');
        setCommunityBottomTabCurrent(activeTab);
        if (selectedFriendOption === 'friend') {
            updateCommunityFriendAlphabetHeight();
            updateCommunityFriendActiveLetter();
        }
        if (activeTab === 'notification') syncCommunityNotificationPermissionPrompt();
        if (activeTab === 'notification') void loadCommunityNotifications();
        else if (activeTab === 'friend') void loadCommunityNotifications(selectedFriendOption === 'friend');
        return activeTab;
    }

    function handleCommunityNotificationNavigation(event) {
        if (event.defaultPrevented || (event.button !== undefined && event.button !== 0)
            || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const destination = new URL('/community?tab=notification', window.location.origin);
        if (destination.pathname === window.location.pathname && destination.search === window.location.search) {
            syncCommunityRouteWithLocation();
            void loadCommunityNotifications(true);
            return;
        }
        try {
            rememberCurrentScroll();
            const notificationReturnLocation = storeCommunityNotificationReturnLocation(window.location.href);
            window.history.pushState(historyStateWith({
                communityView: 'notification', communityTab: 'notification', communityDetailPostId: null,
                communityNotificationReturnLocation: notificationReturnLocation,
                ...newScrollEntryState()
            }), '', `${destination.pathname}${destination.search}`);
            trackActiveScrollEntry();
        } catch (_) {
            window.location.assign(destination.href);
            return;
        }
        syncCommunityRouteWithLocation();
        scrollToPageTop();
    }

    function handleCommunityFriendOptionNavigation(event) {
        const target = event.target;
        const link = target instanceof Element ? target.closest('.community-friend-option-link[data-community-friend-option]') : null;
        if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target === '_blank') return;
        event.preventDefault();
        const destination = new URL(link.href, window.location.href);
        if (destination.pathname === window.location.pathname && destination.search === window.location.search && destination.hash === window.location.hash) {
            syncCommunityRouteWithLocation();
            return;
        }
        try {
            rememberCurrentScroll();
            window.history.pushState(historyStateWith({ communityView: 'friend', communityTab: 'friend', communityDetailPostId: null, ...newScrollEntryState() }), '', `${destination.pathname}${destination.search}`);
            trackActiveScrollEntry();
        } catch (_) {
            window.location.assign(destination.href);
            return;
        }
        syncCommunityRouteWithLocation();
        scrollToPageTop();
    }

    function handleCommunitySidebarNavigation(event) {
        const target = event.target;
        const link = target instanceof Element ? target.closest('.community-home-sidebar-link[data-community-sidebar-view]') : null;
        if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target === '_blank') return;
        const view = link.dataset.communitySidebarView;
        if (!['me', 'event', 'collection', 'activity'].includes(view)) return;
        event.preventDefault();
        if (view === 'me') {
            const destination = new URL('/community/profile/me', window.location.origin);
            if (destination.pathname === window.location.pathname) {
                if (!resolveOwnProfileRoute(currentViewer)) syncCommunityRouteWithLocation();
                return;
            }
            const fromFeed = !profileViewActive && window.location.pathname === '/community'
                && communityTabFromLocation() === 'feed' && !postIdFromLocation();
            let profileReturnScroll = null;
            if (fromFeed) {
                profileFeedScrollPosition = !isCurrentScrollEntryStale() && !pendingScrollRestores.has(currentScrollRestoreKey())
                    ? captureFeedScrollPosition() : scrollPositionForNavigation();
                profileReturnScroll = profileFeedScrollPosition;
            }
            rememberCurrentScroll();
            try {
                window.history.pushState(stateForNewScrollEntry({
                    communityView: 'profile', communityProfileReturnScroll: profileReturnScroll,
                    communityProfileScrollEpoch: scrollEpoch, communityProfileFromFeed: fromFeed
                }), '', destination.pathname);
                trackActiveScrollEntry();
            } catch (_) {
                return;
            }
            if (!resolveOwnProfileRoute(currentViewer)) syncCommunityRouteWithLocation();
            return;
        }
        const destination = new URL('/community', window.location.origin);
        destination.searchParams.set('tab', view);
        if (destination.pathname === window.location.pathname && destination.search === window.location.search) {
            syncCommunityRouteWithLocation();
            return;
        }
        try {
            rememberCurrentScroll();
            window.history.pushState(historyStateWith({
                communityView: 'sidebar', communityTab: view, communitySidebarView: view,
                communityDetailPostId: null, ...newScrollEntryState()
            }), '', `${destination.pathname}${destination.search}`);
            trackActiveScrollEntry();
        } catch (_) {
            window.location.assign(destination.href);
            return;
        }
        syncCommunityRouteWithLocation();
        scrollToPageTop();
    }

    function handleCommunityTabNavigation(event) {
        const target = event.target;
        const link = target instanceof Element ? target.closest('.community-home-bottom-nav-item[data-community-tab]') : null;
        if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target === '_blank') return;
        const tab = link.dataset.communityTab;
        if (!tab || !communityBottomTabLinks.includes(link)) return;
        event.preventDefault();
        const destination = new URL(link.href, window.location.href);
        destination.searchParams.set('tab', tab);
        destination.searchParams.delete('post');
        destination.hash = '';
        if (destination.pathname === window.location.pathname && destination.search === window.location.search && destination.hash === window.location.hash) {
            syncCommunityRouteWithLocation();
            return;
        }
        const activeLink = communityBottomTabLinks.find(item => item.getAttribute('aria-current') === 'page');
        const currentTab = activeLink?.dataset.communityTab || communityTabFromLocation();
        try {
            rememberCurrentScroll();
            if (currentTab !== tab && communityBottomTabLinks.some(item => item.dataset.communityTab === currentTab)) {
                const currentState = window.history.state;
                communityBottomTabViewSnapshots.set(currentTab, {
                    url: window.location.href,
                    state: currentState && typeof currentState === 'object' ? { ...currentState } : {},
                    position: scrollPositionForNavigation(),
                    epoch: scrollEpoch
                });
            }
            const snapshot = communityBottomTabViewSnapshots.get(tab);
            if (snapshot && snapshot.epoch === scrollEpoch && validScrollPosition(snapshot.position)) {
                const savedDestination = new URL(snapshot.url, window.location.href);
                if (savedDestination.origin === window.location.origin && savedDestination.href !== window.location.href) {
                    const restoredState = {
                        ...(snapshot.state && typeof snapshot.state === 'object' ? snapshot.state : {}),
                        ...newScrollEntryState(),
                        communityEntryScrollPosition: snapshot.position,
                        communityEntryScrollEpoch: scrollEpoch
                    };
                    window.history.pushState(restoredState, '', `${savedDestination.pathname}${savedDestination.search}${savedDestination.hash}`);
                    trackActiveScrollEntry();
                    syncCommunityRouteWithLocation();
                    setCommunityBottomTabCurrent(tab);
                    restoreHistoryEntryScroll();
                    return;
                }
            }
            window.history.pushState(historyStateWith({ communityView: tab, communityTab: tab, communityDetailPostId: null, ...newScrollEntryState() }), '', `${destination.pathname}${destination.search}`);
            trackActiveScrollEntry();
        } catch (_) {
            window.location.assign(destination.href);
            return;
        }
        syncCommunityRouteWithLocation();
        scrollToPageTop();
    }

    async function showPostDetail(postId) {
        const requestSequence = ++detailLoadSequence;
        activeDetailPostId = postId;
        let post = findPostById(postId);
        postDetailStatusKey = post ? null : 'communityLoadingPosts';
        renderPosts();
        scrollToPageTop();

        if (!post) {
            try {
                const data = await requestPostAction({ id: postId }, '', 'GET');
                if (!data.post || typeof data.post !== 'object' || data.post.id !== postId) {
                    throw new Error('Community post response is invalid');
                }
                post = applyOwnProfileToAuthor(data.post);
            } catch (error) {
                if (requestSequence !== detailLoadSequence || activeDetailPostId !== postId) return;
                postDetailStatusKey = errorMessageKey(error, 'load');
            }
        }

        if (requestSequence !== detailLoadSequence || activeDetailPostId !== postId) return;
        if (post) {
            if (!posts.some(item => item.id === post.id)) detailOnlyPost = post;
            postDetailStatusKey = null;
        }
        renderPosts();
        if (pendingScrollRestores.has(currentScrollRestoreKey())) restoreHistoryEntryScroll();
        window.requestAnimationFrame(() => {
            if (activeDetailPostId !== postId) return;
            postDetailBack.focus({ preventScroll: true });
            if (pendingCommentsFocusPostId === postId && !commentsSection.hidden) {
                pendingCommentsFocusPostId = null;
                commentsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
    }

    function syncViewWithLocation() {
        if (profileViewActive || isCommunityProfilePath(window.location.pathname)) return;
        const activeTab = syncCommunityTabViewWithLocation();
        const postId = postIdFromLocation();
        if (postId && activeTab === 'feed') {
            if (!hasLoaded && isLoading) return;
            showPostDetail(postId);
        } else if (activeDetailPostId) {
            const previousPostId = activeDetailPostId;
            if (activeTab === 'feed') showUpdatesView(previousPostId);
            else {
                detailLoadSequence += 1;
                activeDetailPostId = null;
                postDetailStatusKey = null;
                renderPosts();
            }
        }
    }

    function ensureFeedLoaded() {
        const mode = requestedPostListMode();
        if (profileViewActive || !mode) return;
        if (loadedPostMode !== mode) {
            loadedPostMode = mode;
            posts = [];
            nextCursor = null;
            hasLoaded = false;
            renderPosts();
        }
        if (hasLoaded || isLoading) return;
        loadPosts({ append: false }).then(() => {
            syncViewWithLocation();
            if (postIdFromLocation()) restoreHistoryEntryScroll();
        });
    }

    function createCommunityPlatformSupportEntry() {
        const card = document.createElement('a');
        card.className = 'community-friend-item community-friend-item-platform';
        card.setAttribute('role', 'listitem');
        card.setAttribute('href', 'mailto:wkjasdkayeah@yeah.net?subject=Echo%20Platforms%20Support');
        card.setAttribute('aria-label', translate('communityPlatformSupportLink'));
        card.setAttribute('data-i18n-aria-label', 'communityPlatformSupportLink');
        card.setAttribute('title', translate('communityPlatformSupportLink'));
        card.setAttribute('data-i18n-title', 'communityPlatformSupportLink');

        const avatar = document.createElement('span');
        avatar.className = 'community-friend-avatar community-friend-avatar-platform';
        avatar.setAttribute('aria-hidden', 'true');
        const logo = document.createElement('img');
        logo.src = '/resource/echo%20logo.png';
        logo.alt = '';
        logo.draggable = false;
        logo.setAttribute('aria-hidden', 'true');
        avatar.append(logo);

        const content = document.createElement('div');
        content.className = 'community-friend-content';
        const name = document.createElement('p');
        name.className = 'community-friend-name';
        name.textContent = 'Echo Platforms';
        const description = document.createElement('p');
        description.className = 'community-friend-handle';
        description.textContent = translate('communityPlatformSupportDescription');
        description.setAttribute('data-i18n', 'communityPlatformSupportDescription');
        content.append(name, description);
        card.append(avatar, content);
        return card;
    }

    function createCommunityFriendSection(titleKey, emptyMessageKey = '') {
        const section = document.createElement('section');
        section.className = 'community-friend-section';
        section.setAttribute('role', 'group');
        const heading = document.createElement('h2');
        const headingId = `community-friend-section-${titleKey}`;
        heading.id = headingId;
        heading.className = 'community-friend-section-heading';
        heading.textContent = translate(titleKey);
        heading.setAttribute('data-i18n', titleKey);
        section.setAttribute('aria-labelledby', headingId);
        const items = document.createElement('div');
        items.className = 'community-friend-section-items';
        items.setAttribute('role', 'list');
        section.append(heading, items);
        if (emptyMessageKey) {
            const emptyMessage = document.createElement('p');
            emptyMessage.className = 'community-friend-section-empty';
            emptyMessage.textContent = translate(emptyMessageKey);
            emptyMessage.setAttribute('data-i18n', emptyMessageKey);
            section.append(emptyMessage);
        }
        communityFriendList.append(section);
        return items;
    }

    const communityFriendAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

    function communityFriendDisplayName(friend) {
        return friend.displayName || friend.handle || friend.username || translate('communityMember');
    }

    function communityFriendLetterKey(displayName) {
        const initial = Array.from(String(displayName || '').trim())[0] || '';
        const normalized = initial.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleUpperCase();
        return /^[A-Z]$/.test(normalized) ? normalized : '#';
    }

    function compareCommunityFriendsByNickname(left, right) {
        const leftName = communityFriendDisplayName(left);
        const rightName = communityFriendDisplayName(right);
        return leftName.localeCompare(rightName, 'en', { sensitivity: 'base', numeric: true })
            || leftName.localeCompare(rightName, 'en', { numeric: true })
            || String(left.handle || left.username || '').localeCompare(String(right.handle || right.username || ''), 'en', { sensitivity: 'base' });
    }

    let communityFriendAlphabetHeightFrame = 0;
    let communityFriendActiveLetterFrame = 0;
    let communityFriendPendingActiveGroupId = '';
    let communityFriendPendingActiveDeadline = 0;
    let communityFriendAlphabetOverscrolling = false;
    function isCommunityFriendScrollOverscrolling() {
        return [mainContent, communityFriendListPanel, document.scrollingElement].some(scroller => {
            if (!scroller || !Number.isFinite(scroller.scrollTop)
                || !Number.isFinite(scroller.scrollHeight) || !Number.isFinite(scroller.clientHeight)) return false;
            const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            return scroller.scrollTop < -1 || scroller.scrollTop > maxScrollTop + 1;
        });
    }

    function setCommunityFriendActiveLetter(button, { autoFollow = false, ensureVisible = false } = {}) {
        const alphabetNav = button?.closest('.community-friend-alphabet');
        if (!alphabetNav || (button.classList.contains('is-current') && !ensureVisible)) return;
        alphabetNav.querySelectorAll('.community-friend-alphabet-link').forEach(link => {
            const isCurrent = link === button;
            link.classList.toggle('is-current', isCurrent);
            if (isCurrent) link.setAttribute('aria-current', 'location');
            else link.removeAttribute('aria-current');
        });
        if (typeof alphabetNav.getBoundingClientRect !== 'function' || typeof button.getBoundingClientRect !== 'function') return;
        const railRect = alphabetNav.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        let targetScrollTop = alphabetNav.scrollTop;
        let autoScrollDirection = 0;
        if (buttonRect.top < railRect.top) {
            targetScrollTop -= railRect.top - buttonRect.top;
            autoScrollDirection = -1;
        } else if (buttonRect.bottom > railRect.bottom) {
            targetScrollTop += buttonRect.bottom - railRect.bottom;
            autoScrollDirection = 1;
        }
        const alphabetRowStep = (button.offsetHeight || 20) + 2;
        if (autoFollow && autoScrollDirection) targetScrollTop += autoScrollDirection * alphabetRowStep * 3;
        const enabledButtons = Array.from(alphabetNav.querySelectorAll('.community-friend-alphabet-link')).filter(link => !link.disabled);
        if (enabledButtons[enabledButtons.length - 1] === button && !ensureVisible && !(autoFollow && autoScrollDirection)) targetScrollTop += (button.offsetHeight || 20) * 3 + 6;
        targetScrollTop = Math.max(0, Math.min(targetScrollTop, alphabetNav.scrollHeight - alphabetNav.clientHeight));
        if (targetScrollTop !== alphabetNav.scrollTop) {
            if (typeof alphabetNav.scrollTo === 'function') alphabetNav.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
            else alphabetNav.scrollTop = targetScrollTop;
        }
        const indicator = alphabetNav.querySelector('.community-friend-alphabet-indicator');
        if (indicator) {
            const y = buttonRect.top - railRect.top + alphabetNav.scrollTop - alphabetNav.clientTop - 7;
            indicator.style.setProperty('--community-friend-alphabet-indicator-y', `${y}px`);
        }
    }

    function updateCommunityFriendActiveLetter() {
        if (communityFriendActiveLetterFrame) return;
        communityFriendActiveLetterFrame = window.requestAnimationFrame(() => {
            communityFriendActiveLetterFrame = 0;
            const alphabetNav = communityFriendList?.querySelector('.community-friend-alphabet');
            const topNav = document.querySelector('.navbar');
            const groups = Array.from(communityFriendList?.querySelectorAll('.community-friend-letter-group') || []);
            if (!alphabetNav || groups.length === 0) return;
            if (isCommunityFriendScrollOverscrolling()) {
                if (!communityFriendAlphabetOverscrolling && typeof alphabetNav.scrollTo === 'function') {
                    alphabetNav.scrollTo({ top: alphabetNav.scrollTop, behavior: 'instant' });
                }
                communityFriendAlphabetOverscrolling = true;
                return;
            }
            const ensureVisible = communityFriendAlphabetOverscrolling;
            communityFriendAlphabetOverscrolling = false;
            const activationLine = (topNav?.getBoundingClientRect().bottom ?? 0) + 20;
            let currentGroup = null;
            if (communityFriendPendingActiveGroupId) {
                const pendingGroup = groups.find(group => group.id === communityFriendPendingActiveGroupId);
                if (pendingGroup && typeof pendingGroup.getBoundingClientRect === 'function') {
                    if (pendingGroup.getBoundingClientRect().top <= activationLine + 4 || Date.now() >= communityFriendPendingActiveDeadline) {
                        currentGroup = pendingGroup;
                    } else {
                        const pendingButton = alphabetNav.querySelector(`[aria-controls="${pendingGroup.id}"]`);
                        if (pendingButton) setCommunityFriendActiveLetter(pendingButton, { autoFollow: true, ensureVisible });
                        return;
                    }
                }
                communityFriendPendingActiveGroupId = '';
                communityFriendPendingActiveDeadline = 0;
            }
            if (!currentGroup) {
                currentGroup = groups[0];
                for (const group of groups) {
                    if (typeof group.getBoundingClientRect !== 'function') break;
                    if (group.getBoundingClientRect().top > activationLine) break;
                    currentGroup = group;
                }
            }
            const button = alphabetNav.querySelector(`[aria-controls="${currentGroup.id}"]`);
            if (button) setCommunityFriendActiveLetter(button, { autoFollow: true, ensureVisible });
        });
    }

    function updateCommunityFriendAlphabetHeight() {
        if (communityFriendAlphabetHeightFrame) return;
        communityFriendAlphabetHeightFrame = window.requestAnimationFrame(() => {
            communityFriendAlphabetHeightFrame = 0;
            const alphabetNav = communityFriendList?.querySelector('.community-friend-alphabet');
            const bottomNav = document.querySelector('.community-home-bottom-nav-inner');
            const topNav = document.querySelector('.navbar');
            if (!alphabetNav || !bottomNav || alphabetNav.hidden) return;
            const contactGroups = alphabetNav.parentElement?.querySelector('.community-friend-contact-groups');
            if (!contactGroups || (alphabetNav.getClientRects && !alphabetNav.getClientRects().length)) return;
            const contactRect = contactGroups.getBoundingClientRect();
            const bottomNavTop = bottomNav.getBoundingClientRect().top;
            const topNavBottom = topNav?.getBoundingClientRect().bottom ?? 0;
            const topLimit = topNavBottom + 16;
            const desiredTop = Math.max(contactRect.top, topLimit);
            const bottomLimit = Math.min(bottomNavTop - 46, contactRect.bottom);
            const availableHeight = Math.max(0, bottomLimit - desiredTop);
            const contactLayout = alphabetNav.parentElement;
            const layoutRect = contactLayout?.getBoundingClientRect();
            alphabetNav.style.setProperty('--community-friend-alphabet-height', `${availableHeight}px`);
            if (layoutRect) alphabetNav.style.setProperty('--community-friend-alphabet-left', `${layoutRect.right - 30}px`);
            alphabetNav.style.top = `${desiredTop}px`;
            // Keep the rail fixed to the viewport rather than inside the scrolling
            // content, so the list's native elastic bounce cannot pull it along.
            alphabetNav.style.transform = 'none';
            alphabetNav.style.visibility = availableHeight < 14 ? 'hidden' : '';
        });
    }
    window.addEventListener('resize', updateCommunityFriendAlphabetHeight, { passive: true });
    window.addEventListener('resize', updateCommunityFriendActiveLetter, { passive: true });
    window.addEventListener('scroll', updateCommunityFriendAlphabetHeight, { passive: true });
    window.addEventListener('scroll', updateCommunityFriendActiveLetter, { passive: true });
    window.addEventListener('scrollend', updateCommunityFriendActiveLetter, { passive: true });
    mainContent?.addEventListener('scroll', updateCommunityFriendAlphabetHeight, { passive: true });
    mainContent?.addEventListener('scroll', updateCommunityFriendActiveLetter, { passive: true });
    mainContent?.addEventListener('scrollend', updateCommunityFriendActiveLetter, { passive: true });
    communityFriendListPanel?.addEventListener('scroll', updateCommunityFriendAlphabetHeight, { passive: true });
    communityFriendListPanel?.addEventListener('scroll', updateCommunityFriendActiveLetter, { passive: true });
    communityFriendListPanel?.addEventListener('scrollend', updateCommunityFriendActiveLetter, { passive: true });

    function renderCommunityFriends() {
        if (!communityFriendList) return;
        communityFriendList.replaceChildren();
        const serviceItems = createCommunityFriendSection('communityFriendSectionService');
        serviceItems.append(createCommunityPlatformSupportEntry());
        createCommunityFriendSection('communityFriendSectionPinned', 'communityFriendPinnedEmpty');
        const communicationItems = createCommunityFriendSection('communityFriendSectionContacts', 'communityFriendContactsEmpty');
        const communicationSection = communicationItems.parentElement;
        const communicationEmptyMessage = communicationSection.querySelector('.community-friend-section-empty');
        const contactLayout = document.createElement('div');
        contactLayout.className = 'community-friend-contact-layout';
        communicationItems.classList.add('community-friend-contact-groups');
        communicationItems.removeAttribute('role');
        const alphabetNav = document.createElement('nav');
        alphabetNav.className = 'community-friend-alphabet';
        alphabetNav.setAttribute('aria-label', 'A–Z nickname index');
        const alphabetIndicator = document.createElement('span');
        alphabetIndicator.className = 'community-friend-alphabet-indicator';
        alphabetIndicator.setAttribute('aria-hidden', 'true');
        alphabetNav.append(alphabetIndicator);
        contactLayout.append(communicationItems, alphabetNav);
        communicationSection.append(contactLayout);

        const friendsToRender = [...communityFriendItems];
        if (communicationEmptyMessage) communicationEmptyMessage.hidden = friendsToRender.length > 0;

        const groupedFriends = new Map([['#', []], ...communityFriendAlphabet.map(letter => [letter, []])]);
        for (const friend of friendsToRender) {
            const displayName = communityFriendDisplayName(friend);
            groupedFriends.get(communityFriendLetterKey(displayName)).push(friend);
        }
        const orderedLetters = ['#', ...communityFriendAlphabet].filter(letter => groupedFriends.get(letter).length > 0);
        const groupElements = new Map();

        for (const letter of orderedLetters) {
            const friends = groupedFriends.get(letter).sort(compareCommunityFriendsByNickname);
            const letterGroup = document.createElement('section');
            letterGroup.className = 'community-friend-letter-group';
            const groupId = `community-friend-letter-${letter === '#' ? 'other' : letter.toLocaleLowerCase()}`;
            letterGroup.id = groupId;
            letterGroup.setAttribute('role', 'group');
            const heading = document.createElement('h3');
            heading.id = `${groupId}-heading`;
            heading.className = 'community-friend-letter-heading';
            heading.textContent = letter.toLocaleUpperCase();
            letterGroup.setAttribute('aria-labelledby', heading.id);
            const letterItems = document.createElement('div');
            letterItems.className = 'community-friend-letter-items';
            letterItems.setAttribute('role', 'list');

            for (const friend of friends) {
                const displayName = communityFriendDisplayName(friend);
                const card = document.createElement('article');
                card.className = 'community-friend-item';
                card.setAttribute('role', 'listitem');
                const avatar = document.createElement('span');
                avatar.className = 'community-friend-avatar';
                avatar.setAttribute('aria-hidden', 'true');
                avatar.textContent = Array.from(displayName.trim())[0] || '?';
                const content = document.createElement('div');
                content.className = 'community-friend-content';
                const name = document.createElement('p');
                name.className = 'community-friend-name';
                name.textContent = displayName;
                const handle = document.createElement('p');
                handle.className = 'community-friend-handle';
                handle.textContent = `@${friend.handle || friend.username || ''}`;
                content.append(name, handle);
                card.append(avatar, content);
                letterItems.append(card);
            }

            letterGroup.append(heading, letterItems);
            communicationItems.append(letterGroup);
            groupElements.set(letter, letterGroup);
        }

        for (const letter of [...(groupElements.has('#') ? ['#'] : []), ...communityFriendAlphabet]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'community-friend-alphabet-link';
            const label = document.createElement('span');
            label.className = 'community-friend-alphabet-label';
            label.textContent = letter === '#' ? '#' : letter.toLocaleUpperCase();
            button.append(label);
            button.disabled = !groupElements.has(letter);
            button.setAttribute('aria-label', letter === '#' ? 'Other names' : letter.toLocaleUpperCase());
            const target = groupElements.get(letter);
            if (target) {
                button.setAttribute('aria-controls', target.id);
                button.addEventListener('click', () => {
                    communityFriendPendingActiveGroupId = target.id;
                    communityFriendPendingActiveDeadline = Date.now() + 2000;
                    setCommunityFriendActiveLetter(button);
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
            }
            alphabetNav.append(button);
        }

        const hasContacts = orderedLetters.length > 0;
        contactLayout.hidden = !hasContacts;
        updateCommunityFriendAlphabetHeight();
        updateCommunityFriendActiveLetter();
    }
    renderCommunityFriends();

    function renderCommunityNotificationItems(list, incomingRequestsOnly = false) {
        if (!list) return;
        const isRequestList = incomingRequestsOnly;
        list.replaceChildren();
        for (const notification of communityNotificationItems) {
            if (!notification || !['incoming_request', 'friend_accepted'].includes(notification.type)) continue;
            if (incomingRequestsOnly && !(notification.type === 'incoming_request' && notification.status === 'pending')) continue;
            const displayName = notification.displayName || notification.handle || notification.username || translate('communityMember');
            const card = document.createElement('article');
            card.className = 'community-notification-item';
            card.setAttribute('role', 'listitem');
            if (isRequestList) card.dataset.communityFriendRequestId = String(notification.id);

            const avatar = document.createElement('span');
            avatar.className = 'community-notification-avatar';
            avatar.setAttribute('aria-hidden', 'true');
            avatar.textContent = Array.from(displayName.trim())[0] || '?';

            const content = document.createElement('div');
            content.className = 'community-notification-content';
            const meta = document.createElement('div');
            meta.className = 'community-notification-meta';
            const handle = document.createElement('span');
            handle.textContent = `@${notification.handle || notification.username || ''}`;
            const time = document.createElement('time');
            const timestamp = Date.parse(notification.createdAt || '');
            if (Number.isFinite(timestamp)) {
                time.dateTime = new Date(timestamp).toISOString();
                renderCommunityDateTime(time, time.dateTime);
            }
            if (isRequestList) {
                const identity = document.createElement('div');
                identity.className = 'community-friend-request-identity';
                const name = document.createElement('span');
                name.className = 'community-friend-request-name';
                name.textContent = displayName;
                handle.className = 'community-friend-request-handle';
                identity.append(name, handle);
                time.className = 'community-friend-request-time';
                content.append(identity, time);
            } else {
                const message = document.createElement('p');
                message.className = 'community-notification-message';
                message.textContent = translate(
                    notification.type === 'incoming_request' ? 'communityNotificationFriendRequest' : 'communityNotificationFriendAccepted',
                    { name: displayName }
                );
                meta.append(handle, time);
                content.append(message, meta);
            }
            card.append(avatar, content);

            if (notification.type === 'incoming_request' && notification.status === 'pending') {
                const actions = document.createElement('div');
                actions.className = isRequestList ? 'community-notification-actions community-friend-request-actions' : 'community-notification-actions';
                const rejectButton = document.createElement('button');
                rejectButton.type = 'button';
                rejectButton.className = 'community-notification-reject';
                rejectButton.disabled = Boolean(notification.accepting || notification.declining);
                if (isRequestList) {
                    rejectButton.setAttribute('aria-label', translate('communityNotificationDecline'));
                    rejectButton.title = translate('communityNotificationDecline');
                    const rejectIcon = document.createElement('img');
                    rejectIcon.setAttribute('src', '/resource/icon/bootstrap-icons/x.svg');
                    rejectIcon.alt = '';
                    rejectButton.append(rejectIcon);
                } else rejectButton.textContent = translate('communityNotificationDecline');
                rejectButton.addEventListener('click', () => { void declineCommunityNotification(notification); });
                const acceptButton = document.createElement('button');
                acceptButton.type = 'button';
                acceptButton.className = 'community-notification-accept';
                acceptButton.disabled = Boolean(notification.accepting || notification.declining);
                if (isRequestList) {
                    acceptButton.setAttribute('aria-label', translate('communityFriendRequestAccept'));
                    acceptButton.title = translate('communityFriendRequestAccept');
                    const acceptIcon = document.createElement('img');
                    acceptIcon.setAttribute('src', '/resource/icon/bootstrap-icons/check2.svg');
                    acceptIcon.alt = '';
                    acceptButton.append(acceptIcon);
                } else acceptButton.textContent = translate('communityFriendRequestAccept');
                acceptButton.addEventListener('click', () => { void acceptCommunityNotification(notification); });
                if (isRequestList) actions.append(acceptButton, rejectButton);
                else actions.append(rejectButton, acceptButton);
                if (notification.actionError) {
                    const error = document.createElement('p');
                    error.className = 'community-notification-action-error';
                    error.setAttribute('role', 'alert');
                    error.textContent = translate(notification.actionError);
                    content.append(error);
                }
                card.append(actions);
            }
            list.append(card);
        }
        if (isRequestList && communityFriendRequestsEmpty) {
            communityFriendRequestsEmpty.hidden = list.children.length > 0;
        }
    }

    function renderCommunityNotifications() {
        renderCommunityNotificationItems(communityNotificationList);
        renderCommunityNotificationItems(communityFriendRequestsList, true);
    }

    function removeCommunityFriendRequestWithAnimation(notification, updateItems) {
        const list = communityFriendRequestsList;
        const requestId = String(notification?.id ?? '');
        const oldCards = list ? Array.from(list.children) : [];
        const oldTops = new Map(oldCards.map(card => [card.dataset.communityFriendRequestId, card.getBoundingClientRect().top]));
        const target = oldCards.find(card => card.dataset.communityFriendRequestId === requestId);
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
        const canAnimate = Boolean(target && list && !reduceMotion && typeof target.animate === 'function');
        let exitingCard = null;
        let listRect = null;
        let targetRect = null;

        if (canAnimate) {
            listRect = list.getBoundingClientRect();
            targetRect = target.getBoundingClientRect();
            exitingCard = target.cloneNode(true);
            exitingCard.removeAttribute('role');
            exitingCard.setAttribute('aria-hidden', 'true');
            exitingCard.inert = true;
            Object.assign(exitingCard.style, {
                position: 'absolute',
                top: `${targetRect.top - listRect.top + list.scrollTop}px`,
                left: `${targetRect.left - listRect.left + list.scrollLeft}px`,
                width: `${targetRect.width}px`,
                height: `${targetRect.height}px`,
                boxSizing: 'border-box',
                margin: '0',
                pointerEvents: 'none',
                zIndex: '1'
            });
        }

        updateItems();
        renderCommunityNotifications();

        if (!canAnimate || !exitingCard || !list || !targetRect) return false;
        list.append(exitingCard);
        for (const card of Array.from(list.children)) {
            if (card === exitingCard) continue;
            const previousTop = oldTops.get(card.dataset.communityFriendRequestId);
            if (!Number.isFinite(previousTop)) continue;
            const deltaY = previousTop - card.getBoundingClientRect().top;
            if (Math.abs(deltaY) < 0.5) continue;
            card.animate(
                [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }],
                { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' }
            );
        }
        const exitAnimation = exitingCard.animate(
            [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(-4px) scale(.985)' }],
            { duration: 240, easing: 'ease-out' }
        );
        exitAnimation.finished.then(() => exitingCard.remove()).catch(() => exitingCard?.remove());
        return true;
    }

    async function acceptCommunityNotification(notification) {
        if (!notification || notification.type !== 'incoming_request' || notification.status !== 'pending'
            || notification.accepting) return;
        if (!notification.handle) return;
        notification.accepting = true;
        notification.actionError = null;
        let requestRemoved = false;
        renderCommunityNotifications();
        try {
            const response = await fetch('/community-api/friend-requests', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipientHandle: notification.handle })
            });
            const result = await readResponse(response);
            if (result.status !== 'accepted') throw new Error('Community friend-request acceptance failed');
            notification.status = 'accepted';
            notification.type = 'friend_accepted';
            communityFriendItems = communityFriendItems.filter(friend => friend.username !== notification.username);
            communityFriendItems.unshift({
                id: notification.id, username: notification.username, handle: notification.handle,
                displayName: notification.displayName
            });
            renderCommunityFriends();
            updateFriendRequestStatus(notification.username, 'accepted');
            requestRemoved = removeCommunityFriendRequestWithAnimation(notification, () => {});
        } catch (_) {
            notification.actionError = 'communityNotificationAcceptError';
        } finally {
            notification.accepting = false;
            if (!requestRemoved) renderCommunityNotifications();
        }
    }

    async function declineCommunityNotification(notification) {
        if (!notification || notification.type !== 'incoming_request' || notification.status !== 'pending'
            || notification.accepting || notification.declining) return;
        if (!notification.handle) return;
        notification.declining = true;
        notification.actionError = null;
        let requestRemoved = false;
        renderCommunityNotifications();
        try {
            const response = await fetch('/community-api/friend-requests', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipientHandle: notification.handle, action: 'decline' })
            });
            const result = await readResponse(response);
            if (result.status !== 'declined') throw new Error('Community friend-request decline failed');
            requestRemoved = removeCommunityFriendRequestWithAnimation(notification, () => {
                communityNotificationItems = communityNotificationItems.filter(item => item !== notification);
            });
            updateFriendRequestStatus(notification.username, 'none');
        } catch (_) {
            notification.actionError = 'communityNotificationDeclineError';
        } finally {
            notification.declining = false;
            if (!requestRemoved) renderCommunityNotifications();
            if (communityNotificationEmpty) communityNotificationEmpty.hidden = communityNotificationItems.length > 0;
        }
    }

    function loadCommunityNotifications(force = false) {
        if (!communityNotificationList || !communityNotificationStatus) return Promise.resolve();
        if (communityNotificationLoadPromise) return communityNotificationLoadPromise;
        if (communityNotificationsLoaded && !force) return Promise.resolve();

        const sequence = ++communityNotificationLoadSequence;
        if (communityFriendStatus) communityFriendStatus.hidden = true;
        if (communityFriendRetry) communityFriendRetry.hidden = true;
        communityFriendList?.setAttribute('aria-busy', 'true');
        if (communityFriendRequestsEmpty) communityFriendRequestsEmpty.hidden = true;
        if (communityFriendRequestsStatus) communityFriendRequestsStatus.hidden = true;
        if (communityFriendRequestsRetry) communityFriendRequestsRetry.hidden = true;
        communityFriendRequestsList?.setAttribute('aria-busy', 'true');
        communityNotificationStatus.textContent = translate('communityNotificationLoading');
        communityNotificationStatus.hidden = false;
        if (communityNotificationRetry) communityNotificationRetry.hidden = true;
        if (communityNotificationEmpty) communityNotificationEmpty.hidden = true;
        communityNotificationList.setAttribute('aria-busy', 'true');

        communityNotificationLoadPromise = (async () => {
            try {
                const response = await fetch('/community-api/friend-requests', {
                    method: 'GET',
                    credentials: 'include',
                    cache: 'no-store',
                    headers: { Accept: 'application/json' }
                });
                const result = await readResponse(response);
                if (!Array.isArray(result.notifications)) throw new Error('Community notification response is invalid');
                if (sequence !== communityNotificationLoadSequence) return;
                communityNotificationItems = result.notifications
                    .filter(item => item && (
                        (item.type === 'incoming_request' && item.status === 'pending')
                        || (item.type === 'friend_accepted' && item.status === 'accepted')
                    ))
                    .map(item => ({
                        id: String(item.id || ''),
                        type: item.type,
                        status: item.status,
                        username: String(item.username || ''),
                        handle: String(item.handle || item.username || ''),
                        displayName: String(item.displayName || item.handle || item.username || ''),
                        createdAt: String(item.createdAt || '')
                    }));
                const friends = Array.isArray(result.friends)
                    ? result.friends
                    : result.notifications.filter(item => item?.status === 'accepted');
                communityFriendItems = friends.map(item => ({
                    id: String(item.id || ''),
                    username: String(item.username || ''),
                    handle: String(item.handle || item.username || ''),
                    displayName: String(item.displayName || item.handle || item.username || '')
                }));
                renderCommunityFriends();
                renderCommunityNotifications();
                communityNotificationsLoaded = true;
                if (communityFriendStatus) communityFriendStatus.hidden = true;
                if (communityFriendRetry) communityFriendRetry.hidden = true;
                if (communityFriendRequestsStatus) communityFriendRequestsStatus.hidden = true;
                if (communityFriendRequestsRetry) communityFriendRequestsRetry.hidden = true;
                communityNotificationStatus.hidden = true;
                if (communityNotificationRetry) communityNotificationRetry.hidden = true;
                if (communityNotificationEmpty) communityNotificationEmpty.hidden = communityNotificationItems.length > 0;
            } catch (_) {
                if (sequence !== communityNotificationLoadSequence) return;
                if (communityFriendStatus) {
                    communityFriendStatus.textContent = translate('communityFriendLoadError');
                    communityFriendStatus.hidden = false;
                }
                if (communityFriendRetry) communityFriendRetry.hidden = false;
                if (communityFriendRequestsStatus) {
                    communityFriendRequestsStatus.textContent = translate('communityFriendLoadError');
                    communityFriendRequestsStatus.hidden = false;
                }
                if (communityFriendRequestsRetry) communityFriendRequestsRetry.hidden = false;
                communityNotificationStatus.textContent = translate('communityNotificationLoadError');
                communityNotificationStatus.hidden = false;
                if (communityNotificationRetry) communityNotificationRetry.hidden = false;
                if (communityNotificationEmpty) communityNotificationEmpty.hidden = true;
            } finally {
                if (sequence === communityNotificationLoadSequence) {
                    communityFriendList?.setAttribute('aria-busy', 'false');
                    communityFriendRequestsList?.setAttribute('aria-busy', 'false');
                    communityNotificationList.setAttribute('aria-busy', 'false');
                    communityNotificationLoadPromise = null;
                }
            }
        })();
        return communityNotificationLoadPromise;
    }

    function syncCommunityRouteWithLocation() {
        syncProfileViewWithLocation();
        ensureFeedLoaded();
        syncViewWithLocation();
    }

    function navigateToPost(postId) {
        const normalizedPostId = normalizePostId(postId);
        const fromProfile = profileViewActive && isCommunityProfilePath(window.location.pathname);
        if (!normalizedPostId || (!fromProfile && window.location.pathname !== '/community') || activeDetailPostId === normalizedPostId) return;

        const destination = fromProfile ? new URL('/community?tab=feed', window.location.origin) : new URL(window.location.href);
        destination.searchParams.set('post', normalizedPostId);
        destination.hash = '';
        const sourceScroll = scrollPositionForNavigation();
        if (!fromProfile && !activeDetailPostId) feedScrollPosition = sourceScroll;
        try {
            rememberCurrentScroll();
            const state = stateForNewScrollEntry({
                communityView: 'detail', communityDetailPostId: normalizedPostId, communityDetailFromProfile: fromProfile,
                communityDetailProfileScroll: fromProfile ? sourceScroll : null
            });
            window.history.pushState(state, '', `${destination.pathname}${destination.search}${destination.hash}`);
            trackActiveScrollEntry();
        } catch (_) {
            window.location.assign(destination.href);
            return;
        }
        if (fromProfile) syncCommunityRouteWithLocation();
        else showPostDetail(normalizedPostId);
    }

    function handlePostContentNavigation(event) {
        const target = event.target;
        if (target instanceof Element && target.closest('a')) return;
        const content = target instanceof Element ? target.closest('.community-home-post-open') : null;
        if (!content || event.defaultPrevented || event.button !== 0 || event.detail > 1 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const selection = window.getSelection && window.getSelection();
        if (selection && !selection.isCollapsed && content.contains(selection.anchorNode) && content.contains(selection.focusNode)) return;
        event.preventDefault();
        navigateToPost(content.dataset.postId);
    }

    function isCommunityProfilePath(pathname) {
        return /^\/community\/profile\/@[^/]+\/?$/.test(pathname);
    }

    function resolveOwnProfileRoute(viewer) {
        if (window.location.pathname !== '/community/profile/me' || !viewer || typeof viewer !== 'object') return false;
        const rawHandle = typeof viewer.handle === 'string' && viewer.handle.trim()
            ? viewer.handle : viewer.username;
        const handle = typeof rawHandle === 'string' ? rawHandle.trim().replace(/^@+/, '') : '';
        if (!handle) return false;
        const destination = new URL(window.location.href);
        destination.pathname = `/community/profile/@${encodeURIComponent(handle)}`;
        const destinationUrl = `${destination.pathname}${destination.search}${destination.hash}`;
        try {
            window.history.replaceState(window.history.state, '', destinationUrl);
        } catch (_) {
            window.location.assign(destination.href);
            return true;
        }
        window.setTimeout(() => {
            if (window.location.pathname === destination.pathname) syncCommunityRouteWithLocation();
        }, 0);
        return true;
    }

    let pendingLegacyProfileTraversal = null;
    let activeProfileHistoryUrl = null;

    function matchingProfileHistoryUrl(value, current) {
        try {
            const url = new URL(value, window.location.href);
            if (url.origin !== current.origin || url.pathname !== current.pathname) return false;
            const tag = url.searchParams.get('tag');
            if (tag && !['feed', 'badge', 'description'].includes(tag)) return false;
            const base = new URL(current.href);
            url.searchParams.delete('tag');
            base.searchParams.delete('tag');
            return url.search === base.search;
        } catch (_) {
            return false;
        }
    }

    // The old tab implementation added history entries. Only traverse past
    // them when the Navigation API proves that a feed entry precedes the
    // uninterrupted same-profile chain; never jump across another page.
    function feedBeforeProfileHistory(navigation, current) {
        if (!navigation || typeof navigation.entries !== 'function' || !navigation.currentEntry) return null;
        const entries = navigation.entries();
        for (let index = navigation.currentEntry.index - 1; index >= 0; index -= 1) {
            const entry = entries[index];
            if (!entry || !entry.sameDocument || !entry.url) return null;
            if (matchingProfileHistoryUrl(entry.url, current)) continue;
            const url = new URL(entry.url, current.href);
            return url.origin === current.origin && url.pathname === '/community'
                && !url.searchParams.has('post')
                && (!url.searchParams.has('tab') || url.searchParams.get('tab') === 'feed')
                ? entry : null;
        }
        return null;
    }

    function traverseToCommunityEntry(navigation, entry, onFailure) {
        try {
            const result = navigation.traverseTo(entry.key);
            result.committed.catch(() => {});
            result.finished.catch(onFailure);
            return true;
        } catch (_) {
            return false;
        }
    }

    function replaceProfileWithFeed() {
        try {
            window.history.replaceState(historyStateWith({
                communityView: 'feed', communityTab: 'feed', communityDetailPostId: null,
                communityDetailFromProfile: false, communityProfileFromFeed: false,
                communityEntryScrollPosition: null, communityEntryScrollEpoch: null
            }), '', '/community?tab=feed');
            syncCommunityRouteWithLocation();
            restoreHistoryEntryScroll();
        } catch (_) {
            window.location.replace('/community?tab=feed');
        }
    }

    function returnFromProfileToFeed() {
        const navigation = window.navigation;
        const current = new URL(window.location.href);
        let feedEntry = null;
        try { feedEntry = feedBeforeProfileHistory(navigation, current); } catch (_) {}
        const currentKey = navigation?.currentEntry?.key;
        if (feedEntry && typeof navigation.traverseTo === 'function'
            && traverseToCommunityEntry(navigation, feedEntry, () => {
                if (navigation.currentEntry?.key === currentKey && isCommunityProfilePath(window.location.pathname)) replaceProfileWithFeed();
            })) return;
        // A marker written only when this version enters a profile from feed
        // identifies the normal one-entry path even without Navigation API.
        if (!navigation && window.history.state?.communityProfileFromFeed === true) {
            window.history.back();
            return;
        }
        replaceProfileWithFeed();
    }

    function trackLegacyProfileTraversal(event) {
        pendingLegacyProfileTraversal = null;
        const navigation = window.navigation;
        if (!navigation || event.navigationType !== 'traverse' || !navigation.currentEntry
            || !event.destination || event.destination.index !== navigation.currentEntry.index - 1
            || !event.destination.sameDocument) return;
        try {
            const current = new URL(navigation.currentEntry.url);
            if (!isCommunityProfilePath(current.pathname)
                || !matchingProfileHistoryUrl(event.destination.url, current)) return;
            const destination = new URL(event.destination.url, current.href);
            if ((destination.searchParams.get('tag') || 'feed') === (current.searchParams.get('tag') || 'feed')) return;
            const feedEntry = feedBeforeProfileHistory(navigation, current);
            if (feedEntry) pendingLegacyProfileTraversal = { incomingKey: event.destination.key, feedEntry };
        } catch (_) {}
    }

    function handleCommunityPopstate() {
        trackActiveScrollEntry();
        const navigation = window.navigation;
        if (pendingLegacyProfileTraversal) {
            const pending = pendingLegacyProfileTraversal;
            pendingLegacyProfileTraversal = null;
            if (navigation && navigation.currentEntry?.key === pending.incomingKey
                && traverseToCommunityEntry(navigation, pending.feedEntry, syncCommunityRouteWithLocation)) return;
        }
        // Older browsers cannot expose history direction or enumerate entries.
        // If a legacy profile-tab entry is reached from the same profile,
        // replace that entry with the feed instead of showing an old tab.
        if ((!navigation || typeof navigation.entries !== 'function') && profileViewActive
            && isCommunityProfilePath(window.location.pathname) && window.history.state?.communityView === 'profile') {
            const handle = window.location.pathname.match(/^\/community\/profile\/@([^/]+)\/?$/);
            let username = handle ? handle[1] : '';
            try { username = decodeURIComponent(username); } catch (_) {}
            const layout = mainContent && mainContent.querySelector('.community-profile-layout');
            const selected = layout && Array.from(layout.querySelectorAll('.community-profile-example-button'))
                .find(button => button.getAttribute('aria-selected') === 'true');
            if (username.toLocaleLowerCase() === profilePostsUsername.toLocaleLowerCase()
                && activeProfileHistoryUrl && matchingProfileHistoryUrl(window.location.href, new URL(activeProfileHistoryUrl))
                && selected && selected.dataset.profileTag !== profileTagFromLocation()) {
                replaceProfileWithFeed();
                return;
            }
        }
        syncCommunityRouteWithLocation();
        restoreHistoryEntryScroll();
    }

    function syncProfileTabView() {
        const layout = mainContent && mainContent.querySelector('.community-profile-layout');
        if (!layout) return;
        activeProfileHistoryUrl = window.location.href;
        const activeTag = profileTagFromLocation();
        for (const button of layout.querySelectorAll('.community-profile-example-button')) {
            const isSelected = button.dataset.profileTag === activeTag;
            button.setAttribute('aria-selected', String(isSelected));
            button.setAttribute('tabindex', isSelected ? '0' : '-1');
        }
        for (const panel of layout.querySelectorAll('[data-profile-tab-panel]')) {
            if (panel.dataset.profileTabPanel === 'badge' && activeTag !== 'badge') panel.communityResetBadgeDetails?.();
            panel.hidden = panel.dataset.profileTabPanel !== activeTag;
        }
    }

    function navigateToProfileTag(tag) {
        if (!['feed', 'badge', 'description'].includes(tag)
            || !profileViewActive || !isCommunityProfilePath(window.location.pathname)) return;
        const destination = new URL(window.location.href);
        destination.searchParams.set('tag', tag);
        destination.hash = '';
        if (destination.pathname === window.location.pathname
            && destination.search === window.location.search
            && destination.hash === window.location.hash) {
            syncProfileTabView();
            return;
        }
        const previousKey = currentScrollRestoreKey();
        try {
            window.history.replaceState(historyStateWith({
                communityView: 'profile'
            }), '', `${destination.pathname}${destination.search}`);
        } catch (_) {
            window.location.replace(destination.href);
            return;
        }
        movePendingScrollRestore(previousKey);
        syncProfileTabView();
    }

    function ensureProfileTagInLocation() {
        const destination = new URL(window.location.href);
        const tag = profileTagFromLocation();
        if (destination.searchParams.get('tag') === tag) return;
        destination.searchParams.set('tag', tag);
        const previousKey = currentScrollRestoreKey();
        try {
            window.history.replaceState(historyStateWith({ communityView: 'profile' }), '', `${destination.pathname}${destination.search}${destination.hash}`);
            movePendingScrollRestore(previousKey);
        } catch (_) {
            window.location.replace(destination.href);
        }
    }

    function profileNavigationFromRenderedLinks(pathname) {
        const links = Array.from(mainContent.querySelectorAll('.community-home-post-avatar-link'));
        const candidates = links.filter(link => {
            if (!link.href) return false;
            try { return new URL(link.href, window.location.href).pathname === pathname; } catch (_) { return false; }
        }).map(link => ({
            pathname,
            profile: link.communityProfileSeed || null,
            sourceAvatar: link.classList.contains('community-home-avatar')
                ? link
                : link.querySelector('.community-home-avatar')
        }));
        return candidates.find(candidate => candidate.sourceAvatar && candidate.sourceAvatar.querySelector('img'))
            || candidates[0] || null;
    }

    function handleProfileNavigation(event) {
        const target = event.target;
        const link = target instanceof Element ? target.closest('.community-home-post-avatar-link') : null;
        if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const destination = new URL(link.href, window.location.href);
        if (destination.origin !== window.location.origin || !isCommunityProfilePath(destination.pathname)) return;
        event.preventDefault();
        if (profileViewActive && destination.pathname === window.location.pathname) return;
        destination.searchParams.set('tag', 'feed');
        const fromFeed = !profileViewActive && window.location.pathname === '/community'
            && communityTabFromLocation() === 'feed' && !postIdFromLocation();
        if (fromFeed && !isCurrentScrollEntryStale() && !pendingScrollRestores.has(currentScrollRestoreKey())) {
            profileFeedScrollPosition = captureFeedScrollPosition();
        } else if (fromFeed) profileFeedScrollPosition = scrollPositionForNavigation();
        else if (!profileFeedScrollPosition && activeDetailPostId) profileFeedScrollPosition = feedScrollPosition;
        pendingProfileNavigation = {
            pathname: destination.pathname,
            profile: link.communityProfileSeed || null,
            sourceAvatar: link.classList.contains('community-home-avatar')
                ? link
                : link.querySelector('.community-home-avatar')
        };
        rememberCurrentScroll();
        window.history.pushState(stateForNewScrollEntry({
            communityView: 'profile',
            communityProfileReturnScroll: profileFeedScrollPosition,
            communityProfileScrollEpoch: scrollEpoch,
            communityProfileFromFeed: fromFeed
        }), '', `${destination.pathname}${destination.search}${destination.hash}`);
        trackActiveScrollEntry();
        syncCommunityRouteWithLocation();
    }

    function mountCommunityDialogs() {
        for (const element of communityDialogElements) {
            if (element && element.parentElement !== document.body) document.body.append(element);
        }
    }

    function restoreBorrowedProfileAvatar() {
        if (!borrowedProfileAvatar) return;
        const { sourceAvatar, image, request } = borrowedProfileAvatar;
        if (sourceAvatar.communityAvatarRequest === request && !sourceAvatar.querySelector('img')) sourceAvatar.replaceChildren(image);
        borrowedProfileAvatar = null;
    }

    function syncProfileViewWithLocation() {
        const shouldShowProfile = isCommunityProfilePath(window.location.pathname);
        if (shouldShowProfile) ensureProfileTagInLocation();
        const profileHandle = shouldShowProfile && window.location.pathname.match(/^\/community\/profile\/@([^/]+)\/?$/);
        let username = profileHandle ? profileHandle[1] : '';
        try { username = decodeURIComponent(username); } catch (_) {}
        if (shouldShowProfile && profileViewActive && username.toLocaleLowerCase() === profilePostsUsername.toLocaleLowerCase()) {
            syncProfileTabView();
            return;
        }
        if (!shouldShowProfile && !profileViewActive) {
            if (suspendedProfileView && !(postIdFromLocation() && window.history.state?.communityDetailFromProfile)) {
                restoreBorrowedProfileAvatar();
                suspendedProfileView = null;
                profilePostsSequence += 1;
                if (profilePostsObserver) profilePostsObserver.disconnect();
                if (viewerRenderPending) renderViewer();
            }
            return;
        }
        if (profileViewActive) mainContent.querySelector('.community-profile-badges-panel')?.communityResetBadgeDetails?.();
        if (shouldShowProfile) {
            const state = window.history.state || {};
            if (validScrollPosition(state.communityProfileReturnScroll)) {
                profileFeedScrollPosition = (state.communityProfileScrollEpoch || '0') === scrollEpoch
                    ? state.communityProfileReturnScroll : topScrollPosition();
            }
            if (!profileViewActive && activeDetailPostId) feedNeedsRenderAfterProfileDetail = true;
            if (!profileViewActive) savedFeedView = [...mainContent.childNodes];
            profileViewActive = true;
            mainContent.classList.add('community-profile-view');
            mountCommunityDialogs();
            if (suspendedProfileView && suspendedProfileView.username.toLocaleLowerCase() === username.toLocaleLowerCase()) {
                const suspended = suspendedProfileView;
                suspendedProfileView = null;
                detailLoadSequence += 1;
                activeDetailPostId = null;
                postDetailStatusKey = null;
                document.documentElement.classList.remove('community-post-detail-mode');
                postDetailView.hidden = true;
                commentsSection.hidden = true;
                mainContent.replaceChildren(...suspended.nodes);
                renderProfilePosts();
                if (!profileDataLoaded) loadProfileAvatar(mainContent, username);
                activeProfileHistoryUrl = window.location.href;
                restoreFeedScrollPosition(suspended.scroll);
                return;
            }
            if (suspendedProfileView) {
                restoreBorrowedProfileAvatar();
                suspendedProfileView = null;
            } else if (profilePostsUsername) {
                restoreBorrowedProfileAvatar();
            }
            const navigation = pendingProfileNavigation && pendingProfileNavigation.pathname === window.location.pathname
                ? pendingProfileNavigation
                : profileNavigationFromRenderedLinks(window.location.pathname);
            pendingProfileNavigation = null;
            const cachedProfile = findCachedCommunityProfile(username);
            const profile = navigation && navigation.profile
                ? { ...cachedProfile, ...navigation.profile, nickname: navigation.profile.nickname || cachedProfile?.nickname || '' }
                : cachedProfile;
            if (ownProfileSnapshot && identityKey(username) === identityKey(ownProfileSnapshot.handle)) Object.assign(profile, ownProfileSnapshot);
            detailLoadSequence += 1;
            activeDetailPostId = null;
            postDetailStatusKey = null;
            document.documentElement.classList.remove('community-post-detail-mode');
            postDetailView.hidden = true;
            commentsSection.hidden = true;
            mainContent.replaceChildren(createProfileLayout(username, profile, navigation && navigation.sourceAvatar));
            profileDataLoaded = false;
            loadProfileAvatar(mainContent, username);
            startProfilePosts(username);
            scrollToPageTop();
        } else {
            const toProfileDetail = Boolean(postIdFromLocation() && window.history.state?.communityDetailFromProfile);
            if (toProfileDetail) {
                suspendedProfileView = {
                    username: profilePostsUsername, nodes: [...mainContent.childNodes],
                    scroll: window.history.state?.communityDetailProfileScroll || captureFeedScrollPosition()
                };
                feedNeedsRenderAfterProfileDetail = true;
                if (profilePostsObserver) profilePostsObserver.disconnect();
            } else {
                profileLoadSequence += 1;
                profilePostsSequence += 1;
                if (profilePostsObserver) profilePostsObserver.disconnect();
                restoreBorrowedProfileAvatar();
            }
            mainContent.replaceChildren(...savedFeedView);
            savedFeedView = [];
            profileViewActive = false;
            mainContent.classList.remove('community-profile-view');
            if (!toProfileDetail && viewerRenderPending) renderViewer();
            applyCurrentCommunityTranslations();
            if (toProfileDetail) return;
            if (feedNeedsRenderAfterProfileDetail) {
                feedNeedsRenderAfterProfileDetail = false;
                renderPosts();
            } else {
                for (const card of postsElement.querySelectorAll('.community-home-post')) {
                    const post = posts.find(item => item.id === card.dataset.postId);
                    if (!post) continue;
                    syncPostFooter(post, card);
                    card.querySelector('.community-home-post-visibility-toggle')?.communitySyncVisibilityAction?.();
                }
            }
            if (communityTabFromLocation() === 'feed' && !postIdFromLocation()) {
                if (!hasLoaded) {
                    profileFeedScrollRestorePending = Boolean(profileFeedScrollPosition);
                } else {
                    restoreFeedScrollPosition(profileFeedScrollPosition);
                    profileFeedScrollPosition = null;
                    profileFeedScrollRestorePending = false;
                }
            }
        }
    }

    function applyCurrentCommunityTranslations() {
        const i18n = window.SiteI18n;
        if (!i18n || typeof i18n.apply !== 'function') return;
        const targets = new Set(profileViewActive && savedFeedView.length ? savedFeedView : [mainContent]);
        if (profileViewActive && mainContent) targets.add(mainContent);
        for (const target of targets) {
            if (target && target.nodeType === 1) i18n.apply(target, { namespace: 'community' });
        }
    }

    function handlePostContentKeydown(event) {
        const target = event.target;
        if (target instanceof Element && target.closest('a')) return;
        const content = target instanceof Element ? target.closest('.community-home-post-open') : null;
        if (!content || event.defaultPrevented || event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigateToPost(content.dataset.postId);
    }

    function handlePostDetailBack(event) {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || postDetailBack.target === '_blank') return;
        event.preventDefault();
        if (window.history.state && window.history.state.communityDetailFromProfile) {
            window.history.back();
            return;
        }
        const previousPostId = activeDetailPostId;
        const destination = new URL(window.location.href);
        destination.searchParams.delete('post');
        window.history.replaceState(
            historyStateWith({ communityView: 'feed', communityDetailPostId: null, communityEntryScrollPosition: null, communityEntryScrollEpoch: null }),
            '',
            `${destination.pathname}${destination.search}${destination.hash}`
        );
        showUpdatesView(previousPostId);
    }

    async function publishPost(event) {
        event.preventDefault();
        const content = textarea.value;
        const count = characterCount(content);
        if (registrationRequired || isPosting || !content.trim() || count > maxCharacters) {
            updateComposer();
            return;
        }

        isPosting = true;
        setPostStatus(null);
        setDialogStatus(null);
        updateComposer();
        try {
            const response = await fetch(endpoint, {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ content })
            });
            const data = await readResponse(response);
            if (!data.post || typeof data.post !== 'object') throw new Error('Community post response is invalid');
            applyOwnProfileToAuthor(data.post);
            registrationRequired = false;
            textarea.disabled = false;
            if (data.post.id) locallyPublishedPosts.set(data.post.id, data.post);
            posts = [data.post, ...posts.filter(post => post.id !== data.post.id)];
            hasLoaded = true;
            setPostsStatus(null);
            if (!currentViewer && typeof data.post.username === 'string') {
                currentViewer = { username: data.post.username, handle: data.post.handle, avatarUrl: data.post.avatarUrl || null };
                renderViewer();
            }
            textarea.value = '';
            updateComposer();
            renderPosts();
            setDialogStatus(null);
            if (composerModal.classList.contains('open')) closeComposer();
        } catch (error) {
            registrationRequired = Boolean(error && (error.status === 403 || error.registrationRequired));
            if (registrationRequired) {
                textarea.disabled = true;
                updateComposer();
                setDialogStatus('communityRegistrationRequired');
            } else {
                const messageKey = errorMessageKey(error, 'publish');
                setDialogStatus(messageKey);
            }
        } finally {
            isPosting = false;
            updateComposer();
        }
    }

    const exampleButtonPressedPointers = new Map();
    const exampleButtonPressedTouches = new Set();
    const profileTabsReleasedByPointer = new WeakSet();
    const profileTabReleaseAnimations = new WeakMap();
    let exampleButtonDocumentListenersBound = false;

    function cancelProfileTabReleaseAnimation(button) {
        const animation = button && profileTabReleaseAnimations.get(button);
        if (animation && typeof animation.cancel === 'function') animation.cancel();
        if (button) profileTabReleaseAnimations.delete(button);
    }

    function animateProfileTabRelease(button, pointerType = 'touch') {
        if (!button || !button.classList.contains('community-profile-example-button') || typeof button.animate !== 'function') return;
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const startTransform = pointerType === 'mouse' ? 'scale(1.08)' : 'translateY(2px) scale(.98)';
        const overshootTransform = pointerType === 'mouse' ? 'scale(.98)' : 'translateY(-1px) scale(1.02)';
        let endTransform = 'translateY(0) scale(1)';
        if (pointerType === 'mouse') {
            try { if (button.matches(':hover')) endTransform = 'scale(1.12)'; } catch (_) {}
        }
        try {
            const animation = button.animate([
                { transform: startTransform, offset: 0 },
                { transform: overshootTransform, offset: .58 },
                { transform: endTransform, offset: 1 }
            ], { duration: 360, easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'none' });
            if (animation) profileTabReleaseAnimations.set(button, animation);
        } catch (_) {}
    }

    function bindExampleButtonFeedback(button) {
        button.addEventListener('pointerdown', event => {
            const pointerType = event.pointerType || 'touch';
            cancelProfileTabReleaseAnimation(button);
            exampleButtonPressedPointers.set(event.pointerId, { button, pointerType });
            if (pointerType !== 'mouse') button.classList.add('is-touch-pressed');
        }, { capture: true });
        button.addEventListener('touchstart', () => {
            cancelProfileTabReleaseAnimation(button);
            profileTabsReleasedByPointer.delete(button);
            exampleButtonPressedTouches.add(button);
            button.classList.add('is-touch-pressed');
        }, { capture: true, passive: true });
        button.addEventListener('click', () => button.classList.add('is-highlighted'));
        if (exampleButtonDocumentListenersBound) return;
        exampleButtonDocumentListenersBound = true;
        ['pointerup', 'pointercancel'].forEach(type => {
            document.addEventListener(type, event => {
                const pointerPress = exampleButtonPressedPointers.get(event.pointerId);
                if (!pointerPress) return;
                const { button: pressedButton, pointerType } = pointerPress;
                if (pointerType !== 'mouse') pressedButton.classList.remove('is-touch-pressed');
                if (pointerType !== 'mouse' && pressedButton.classList.contains('community-profile-example-button')) profileTabsReleasedByPointer.add(pressedButton);
                animateProfileTabRelease(pressedButton, pointerType);
                exampleButtonPressedPointers.delete(event.pointerId);
            });
        });
        ['touchend', 'touchcancel'].forEach(type => {
            document.addEventListener(type, () => {
                for (const pressedButton of exampleButtonPressedTouches) {
                    pressedButton.classList.remove('is-touch-pressed');
                    if (profileTabsReleasedByPointer.has(pressedButton)) profileTabsReleasedByPointer.delete(pressedButton);
                    else animateProfileTabRelease(pressedButton);
                }
                exampleButtonPressedTouches.clear();
            }, { capture: true, passive: true });
        });
        document.addEventListener('pointerdown', event => {
            const targetButton = event.target instanceof Element ? event.target.closest('.community-home-example-button') : null;
            for (const candidate of document.querySelectorAll('.community-home-example-button')) {
                if (candidate !== targetButton) candidate.classList.remove('is-highlighted');
            }
        });
    }

    function bindUiEvents() {
        communityFriendOptionLinks.forEach(bindExampleButtonFeedback);
        document.addEventListener('click', handleCommunitySidebarNavigation);
        document.addEventListener('click', handleProfileNavigation);
        document.addEventListener('click', handleCommunityFriendOptionNavigation);
        document.addEventListener('click', handleCommunityTabNavigation);
        communityNotificationButton?.addEventListener('click', handleCommunityNotificationNavigation);
        communityNotificationPermissionAllow?.addEventListener('click', () => { void requestCommunityNotificationPermission(); });
        communityNotificationPermissionClose?.addEventListener('click', closeCommunityNotificationPermissionPrompt);
        communityFriendRetry?.addEventListener('click', () => { void loadCommunityNotifications(true); });
        communityFriendRequestsRetry?.addEventListener('click', () => { void loadCommunityNotifications(true); });
        communityNotificationRetry?.addEventListener('click', () => { void loadCommunityNotifications(true); });
        window.addEventListener('community:profile-snapshot-change', onOwnProfileSnapshotChange);
        window.addEventListener('community:display-format-change', refreshRenderedDates);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && profileViewActive && profilePostsUsername
                && identityKey(profilePostsUsername) !== identityKey(ownProfileSnapshot?.handle)) {
                loadProfileAvatar(mainContent, profilePostsUsername);
            }
        });
        window.addEventListener('popstate', handleCommunityPopstate);
        window.navigation?.addEventListener('navigate', trackLegacyProfileTraversal);
        window.addEventListener('pagehide', () => {
            // WebKit may expose the destination's state before hiding this document.
            if (!activeScrollEntryId) return;
            if (window.history.state?.communityScrollEntryId === activeScrollEntryId) rememberCurrentScroll();
            else saveActiveScrollFallback();
        });
        window.addEventListener('community-loading-complete', () => {
            if (pendingScrollRestores.has(currentScrollRestoreKey()) || isCurrentScrollEntryStale()) restoreHistoryEntryScroll();
        });
        window.addEventListener('pageshow', event => {
            if (!event.persisted) {
                if (isHistoryNavigation() || (!isReloadNavigation() && isCurrentScrollEntryStale())) restoreHistoryEntryScroll();
                return;
            }
            if (profileViewActive && profilePostsUsername
                && identityKey(profilePostsUsername) !== identityKey(ownProfileSnapshot?.handle)) {
                loadProfileAvatar(mainContent, profilePostsUsername);
            }
            const currentEpoch = readScrollEpoch();
            if (currentEpoch !== scrollEpoch) {
                scrollEpoch = currentEpoch;
                feedScrollPosition = topScrollPosition();
                profileFeedScrollPosition = topScrollPosition();
                profileFeedScrollRestorePending = false;
                if (suspendedProfileView) suspendedProfileView.scroll = topScrollPosition();
            }
            syncCommunityRouteWithLocation();
            if (postIdFromLocation() || isCurrentScrollEntryStale() || pendingScrollRestores.has(currentScrollRestoreKey())) restoreHistoryEntryScroll();
            trackActiveScrollEntry();
        });
        document.addEventListener('click', event => {
            const target = event.target;
            if (target instanceof Element && target.closest('.community-home-post-meta-tooltip')) return;
            const clickedMetric = target instanceof Element ? target.closest('.community-home-post-meta-trigger') : null;
            for (const metric of document.querySelectorAll('.community-home-post-meta-trigger[aria-expanded="true"]')) {
                const belongsToClickedTooltip = clickedMetric
                    && metric.getAttribute('aria-controls') === clickedMetric.getAttribute('aria-controls');
                if (!belongsToClickedTooltip) setPostMetaTooltipOpen(metric, false);
            }
        });
        document.addEventListener('wheel', event => {
            const target = event.target;
            viewTooltipScrollGestureUntil = target instanceof Element && target.closest('.community-home-post-meta-tooltip')
                ? Date.now() + 1200
                : 0;
        }, true);
        document.addEventListener('pointerdown', event => {
            const target = event.target;
            viewTooltipScrollGestureUntil = target instanceof Element && target.closest('.community-home-post-meta-tooltip')
                ? Date.now() + 1200
                : 0;
        }, true);
        document.addEventListener('scroll', event => {
            const target = event.target;
            if (target instanceof Element && target.closest('.community-home-post-meta-tooltip')) return;
            if (Date.now() < viewTooltipScrollGestureUntil) return;
            for (const metric of document.querySelectorAll('.community-home-post-meta-trigger[aria-expanded="true"]')) {
                setPostMetaTooltipOpen(metric, false);
            }
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            const metric = document.querySelector('.community-home-post-meta-trigger[aria-expanded="true"]');
            if (!metric) return;
            setPostMetaTooltipOpen(metric, false, true);
        });
        form.addEventListener('submit', publishPost);
        const suppressRepeatedClickSelection = event => {
            if (event.button !== 0 || event.detail < 2) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('.community-friend-option-heading, a, button, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"]')) return;
            event.preventDefault();
            window.getSelection()?.removeAllRanges();
        };
        // Cancel only repeated presses before the browser paints its native word/paragraph selection.
        // The first press (detail === 1) is untouched, so ordinary press-and-drag selection still works.
        mainContent?.addEventListener('mousedown', suppressRepeatedClickSelection, true);
        mainContent?.addEventListener('mouseup', suppressRepeatedClickSelection, true);
        mainContent?.addEventListener('dblclick', suppressRepeatedClickSelection, true);
        mainContent?.addEventListener('click', handlePostContentNavigation);
        mainContent?.addEventListener('keydown', handlePostContentKeydown);
        postDetailBack.addEventListener('click', handlePostDetailBack);
        composeTrigger.addEventListener('click', openComposer);
        composerCloseButton.addEventListener('click', () => closeComposer());
        composerModal.addEventListener('pointerdown', event => {
            backdropPressStartedInInputMode = event.target === composerModal && document.activeElement === textarea;
        }, true);
        composerModal.addEventListener('pointercancel', () => {
            backdropPressStartedInInputMode = false;
        });
        composerModal.addEventListener('click', event => {
            if (event.target !== composerModal) {
                backdropPressStartedInInputMode = false;
                return;
            }
            const inputWasActive = backdropPressStartedInInputMode || document.activeElement === textarea;
            backdropPressStartedInInputMode = false;
            if (inputWasActive) {
                textarea.blur();
                return;
            }
            closeComposer();
        });
        visibilityConfirmationCloseButton.addEventListener('click', () => {
            if (!isChangingVisibility) closeVisibilityConfirmation();
        });
        visibilityConfirmationCancelButton.addEventListener('click', () => {
            if (!isChangingVisibility) closeVisibilityConfirmation();
        });
        visibilityConfirmationSubmitButton.addEventListener('click', confirmVisibilityChange);
        visibilityConfirmationModal.addEventListener('click', event => {
            if (event.target === visibilityConfirmationModal && !isChangingVisibility) closeVisibilityConfirmation();
        });
        deleteConfirmationCloseButton.addEventListener('click', () => {
            if (!isDeletingPost) closeDeleteConfirmation();
        });
        deleteConfirmationCancelButton.addEventListener('click', () => {
            if (!isDeletingPost) closeDeleteConfirmation();
        });
        deleteConfirmationSubmitButton.addEventListener('click', confirmDeletePost);
        deleteConfirmationModal.addEventListener('click', event => {
            if (event.target === deleteConfirmationModal && !isDeletingPost) closeDeleteConfirmation();
        });
        document.addEventListener('keydown', handleComposerKeydown);
        document.addEventListener('keydown', handleVisibilityConfirmationKeydown);
        document.addEventListener('keydown', handleDeleteConfirmationKeydown);
        document.addEventListener('click', event => {
            const target = event.target;
            if (target instanceof Element && target.closest('.community-home-post-actions')) return;
            closeOpenPostMenus();
        });
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !document.querySelector('.community-home-post-menu:not([hidden])')) return;
            closeOpenPostMenus(true);
            event.preventDefault();
        });
        textarea.addEventListener('input', () => {
            if (dialogStatusKey && dialogStatusKey !== 'communityPostTooLong') {
                if (postStatusKey === dialogStatusKey) setPostStatus(null);
                setDialogStatus(null);
            }
            updateComposer();
        });
        bindExampleButtonFeedback(composeTrigger);
        bindExampleButtonFeedback(submitButton);
        updateComposer();
    }

    function onLanguageChange() {
        applyCurrentCommunityTranslations();
        syncDislikeHintTranslations();
        renderCommunityNotificationPermissionFeedback();
        const firstStart = !started;
        started = true;

        updateComposer();
        if (postStatusKey) setPostStatus(postStatusKey);
        if (dialogStatusKey) setDialogStatus(dialogStatusKey);
        if (postsStatusKey) setPostsStatus(postsStatusKey);
        if (visibilityConfirmationStatusKey) setVisibilityConfirmationStatus(visibilityConfirmationStatusKey);
        if (deleteConfirmationStatusKey) setDeleteConfirmationStatus(deleteConfirmationStatusKey);
        renderViewer();
        if (firstStart) renderPosts();
        else refreshRenderedLanguage();
        if (profileViewActive) {
            const profileLayout = mainContent.querySelector('.community-profile-layout');
            if (profileLayout) {
                const labelsByTag = {
                    feed: 'communityProfileTabFeed',
                    badge: 'communityProfileTabBadge',
                    description: 'communityProfileTabDescription'
                };
                const tabs = profileLayout.querySelector('.community-profile-example-actions');
                if (tabs) tabs.setAttribute('aria-label', translate('communityProfileSections'));
                for (const button of profileLayout.querySelectorAll('.community-profile-example-button')) {
                    button.setAttribute('aria-label', translate(labelsByTag[button.dataset.profileTag]));
                }
                for (const panel of profileLayout.querySelectorAll('[data-profile-tab-panel]')) {
                    const labelKey = labelsByTag[panel.dataset.profileTabPanel];
                    if (labelKey) panel.setAttribute('aria-label', translate(labelKey));
                }
                const badgesEmptyState = profileLayout.querySelector('.community-profile-badges-empty');
                if (badgesEmptyState) badgesEmptyState.textContent = translate('communityProfileNoBadges');
                const officialVerificationLabel = translate('communityProfileBadgeOfficialVerified');
                for (const badge of profileLayout.querySelectorAll('.community-profile-badge-official')) {
                    badge.setAttribute('aria-label', officialVerificationLabel);
                    badge.title = officialVerificationLabel;
                }
                const officialEmployeeLabel = translate('communityProfileBadgeOfficialEmployee');
                for (const badge of profileLayout.querySelectorAll('.community-profile-badge-employee')) {
                    badge.setAttribute('aria-label', officialEmployeeLabel);
                    badge.title = officialEmployeeLabel;
                }
                const communityCareLabel = translate('communityProfileBadgeCommunityCare');
                for (const badge of profileLayout.querySelectorAll('.community-profile-badge-community')) {
                    badge.setAttribute('aria-label', communityCareLabel);
                    badge.title = communityCareLabel;
                }
                const membershipLabel = translate('communityProfileBadgeMembership');
                for (const badge of profileLayout.querySelectorAll('.community-profile-badge-membership')) {
                    badge.setAttribute('aria-label', membershipLabel);
                    badge.title = membershipLabel;
                }
                for (const badge of profileLayout.querySelectorAll('.community-profile-badge-organization[tabindex="0"]')) {
                    const organizationLabel = translate('communityProfileBadgeDetailOrganizationTitle');
                    badge.setAttribute('aria-label', organizationLabel);
                    badge.title = organizationLabel;
                }
                const badgeDetail = profileLayout.querySelector('.community-profile-badge-detail');
                const badgeDetailTitle = badgeDetail?.querySelector('.community-profile-badge-detail-title');
                const badgeDetailDescription = badgeDetail?.querySelector('.community-profile-badge-detail-description');
                if (badgeDetailTitle?.dataset.i18n) badgeDetailTitle.textContent = translate(badgeDetailTitle.dataset.i18n);
                if (badgeDetailDescription?.dataset.i18n) badgeDetailDescription.textContent = translate(badgeDetailDescription.dataset.i18n);
            }
            const description = mainContent.querySelector('.community-profile-description');
            if (description && description.getAttribute('data-i18n') === 'communityProfileNoDescription') setProfileDescription(description, '');
            renderProfilePersonalInfo(profileLayout);
        }
        if (firstStart) syncCommunityRouteWithLocation();
    }

    initializeCommunityDesktopNavTooltip();
    initializeScrollEntry();
    trackActiveScrollEntry();
    mountCommunityDialogs();
    bindUiEvents();
    initializeDislikeHint();
    initializeFriendRequestToast();
    if (initialProfileMatch) {
        ensureProfileTagInLocation();
        savedFeedView = [...mainContent.childNodes];
        mainContent.classList.add('community-profile-view');
        mountCommunityDialogs();
        mainContent.replaceChildren(createProfileLayout(initialProfileUsername, findCachedCommunityProfile(initialProfileUsername)));
        loadProfileAvatar(mainContent, initialProfileUsername);
        startProfilePosts(initialProfileUsername);
    }
    window.communityReturnFromProfile = returnFromProfileToFeed;
    window.communityProfileSpaReady = true;
    setRegistrationLinks();
    window.addEventListener('site:languagechange', onLanguageChange);
    if (window.SiteI18n && window.SiteI18n.locale) onLanguageChange();
})();
