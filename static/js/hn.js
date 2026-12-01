if ('serviceWorker' in navigator) {
    // Hand what this page loaded to a newly installed worker, so it is readable offline right away
    if (!navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready.then(registration => registration.active.postMessage(
            [location.href, ...performance.getEntriesByType('resource').map(entry => entry.name)]));
    }
    navigator.serviceWorker.register('/sw.js');
    // Sent when the page was shown from the cache and a newer copy has arrived
    navigator.serviceWorker.onmessage = event => event.data === 'reload' && location.reload();
    // Refresh the saved copy hourly, so a later open over a slow network falls back to a recent one
    setInterval(() => navigator.serviceWorker.ready.then(registration => registration.active.postMessage([location.href])),
        60 * 60 * 1000);
}

// Theme toggle: the icon shows the theme a click switches to
function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    $('#theme-toggle i').attr('class', theme === 'dark' ? 'fa fa-sun-o' : 'fa fa-moon-o');
}
applyTheme(document.documentElement.getAttribute('data-theme'));
// Keep following the system scheme until the user picks a theme explicitly.
// Use onchange because old Safari lacks addEventListener here, and the error would abort this script.
matchMedia('(prefers-color-scheme: dark)').onchange = e => {
    if (!localStorage.getItem('theme')) applyTheme(e.matches ? 'dark' : 'light');
};
$('#theme-toggle').click(e => {
    e.preventDefault();
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem('theme', next);
});

function updateUrlHash(newParams) {
    const params = new URLSearchParams(window.location.hash.substring(1));
    for (const [key, value] of Object.entries(newParams)) {
        if (value !== null && value !== undefined && value !== '') {
            params.set(key, value);
        } else {
            params.delete(key);
        }
    }
    history.replaceState(null, null, `#${params}`);
}

// What each sort key reads from a story, ties keep the HN rank
const sortKeys = {
    rank: item => $(item).data('rank'),
    score: item => parseInt($(item).find('.score').text()) || 0,
    comments: item => parseInt($(item).find('.comment').text()) || 0,
    time: item => Date.parse($(item).find('.last-updated').data('submitted')),
};

// Rank starts ascending and the others descending
function applyAndRenderSort(sortBy, sortOrder = sortBy === 'rank' ? 'asc' : 'desc') {
    const key = sortKeys[sortBy];
    if (!key) return;
    const sign = sortOrder === 'asc' ? 1 : -1;
    const articles = $('.container > .post-item').get();
    const isAd = item => $(item).hasClass('ad');
    const news = articles.filter(item => !isAd(item)).sort((a, b) => sign * (key(a) - key(b)) || sortKeys.rank(a) - sortKeys.rank(b));
    articles.forEach((item, index) => isAd(item) && news.splice(index, 0, item));  // Ads keep their slots
    $(news).insertBefore('.container > footer');
    // Mark the current key, its order picks the arrow beside it
    $('.sort-dropdown').attr('data-order', sortOrder)
        .find('li').removeClass('active').has(`[data-sort="${sortBy}"]`).addClass('active');
    updateUrlHash({sort: sortBy, order: sortOrder});
}

function applyAndRenderFilter(topN) {
    const all = !(topN > 0);
    // Mark the current choice, All carries -1
    $('.filter-dropdown li').removeClass('active')
        .filter((i, li) => parseInt($('a', li).data('top')) === (all ? -1 : topN)).addClass('active');
    if (all) {
        $('article').show();
        return;
    }

    let points = $.map($('article'), function (e) {
        return parseInt($(e).find('.post-meta .score').text() || 0);
    }).sort(function (a, b) {
        return b - a;
    });

    let threshold = 0;
    if (topN < points.length) {
        threshold = points[topN - 1];
    }

    $('article').each(function () {
        let scoreDom = $(this).find('.post-meta .score');
        if (!scoreDom.length) {
            return; // ads
        }
        let point = parseInt(scoreDom.text() || 0);
        if (point >= threshold) {
            $(this).show();
        } else {
            $(this).hide();
        }
    });
}

function setupSortHandlers() {
    $('.sort-dropdown .dropdown-menu a').click(function () {
        const sortBy = $(this).data('sort'), menu = $('.sort-dropdown');
        // Clicking the current key again reverses its order
        const reversed = menu.find('.active > a').data('sort') === sortBy
            ? {asc: 'desc', desc: 'asc'}[menu.attr('data-order')] : undefined;
        applyAndRenderSort(sortBy, reversed);
        menu.removeClass('open');
        return false;
    });
}

function setupFilterHandlers() {
    $('.navbar-nav>li.filter-dropdown .dropdown-menu a').click(function () {
        let topN = parseInt($(this).data('top'));
        applyAndRenderFilter(topN);
        if (topN === -1) {
            topN = ''; // Clear filter
        }
        updateUrlHash({filter: topN});
        $('.navbar-nav>li.filter-dropdown').removeClass("open");
        return false;
    });
}

// Initial setup on page load
$(function () {
    setupSortHandlers();
    setupFilterHandlers();

    $('#daily-picker').change(function () {
        if (this.value) location.href = $(this).data('url').replace('DATE', this.value);
    });

    const urlParams = new URLSearchParams(window.location.hash.substring(1));

    // Filter first
    const filterBy = urlParams.get('filter');
    if (filterBy) {
        applyAndRenderFilter(parseInt(filterBy));
    }

    // Apply sorting from hash
    const sortBy = urlParams.get('sort');
    if (sortBy) {
        applyAndRenderSort(sortBy, urlParams.get('order') || undefined);
    }
});

// Back to top, ringed by how far the page has been read. Built here, so archives generated before it get it too.
// The dash runs just over the ring's 2πr, as Chrome scales one by pathLength to short of it and leaves a gap when full
const RING = 126;
const scrollTop = $(`<button type="button" class="scroll-top" title="Back to top" aria-label="Back to top">
    <svg viewBox="0 0 44 44" aria-hidden="true"><circle class="scroll-track" cx="22" cy="22" r="20"></circle>
        <circle class="scroll-progress" cx="22" cy="22" r="20" stroke-dasharray="${RING}"></circle>
        <circle class="scroll-disc" cx="22" cy="22" r="16"></circle></svg>
    <i class="fa fa-arrow-up" aria-hidden="true"></i></button>`).appendTo('body');
const scrollProgress = scrollTop.find('.scroll-progress')[0];
let scrollFrame = 0;
function renderScroll() {
    scrollFrame = 0;
    const max = document.documentElement.scrollHeight - innerHeight;
    scrollProgress.style.strokeDashoffset = max > 0 ? RING * Math.max(1 - scrollY / max, 0) : 0;
    scrollTop.toggleClass('visible', scrollY > innerHeight / 2);
}
// At most once a frame, and passive so scrolling never waits on it
const scheduleScroll = () => scrollFrame || (scrollFrame = requestAnimationFrame(renderScroll));
addEventListener('scroll', scheduleScroll, {passive: true});
addEventListener('resize', scheduleScroll);
renderScroll();
scrollTop.click(() => scrollTo({top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}));

// Archives generated with arrows beside the old scroll-up button get the pager of newer pages instead
const legacyDays = $('.day-nav');
if (legacyDays.find('a').length && !$('.day-pager').length) {
    const pager = $('<ul class="day-pager">');
    legacyDays.find('a').each((i, a) => {
        const newer = $(a).hasClass('newer'), day = a.title.replace('Archive of ', '');
        pager.append($('<li>').addClass(newer ? 'previous' : 'next').append($('<a>')
            .attr({href: a.href, rel: newer ? 'prev' : 'next', title: `${a.title} (${newer ? '←' : '→'})`})
            .text(newer ? '← Newer' : 'Older →').append($('<span>').text(day))));
    });
    $('<nav aria-label="Archive days">').append(pager).prependTo('.container > footer');
}
legacyDays.remove();

// Arrow keys step through the days, unless typing, in a dialog or with a modifier held
$(document).keydown(e => {
    const side = {ArrowLeft: 'previous', ArrowRight: 'next'}[e.key];
    if (!side || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || $('body').hasClass('modal-open')
        || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
    const link = $(`.day-pager .${side} a`)[0];
    if (link) location.href = link.href;
});
// Submit times read like "3 hours ago", as humanize-duration did with largest: 1 and round: true. The time is split
// into units, then rounded from the smallest unit up, each carried into the next larger one, down to a single unit
const timeUnits = [['year', 31557600000], ['month', 2629800000], ['week', 604800000], ['day', 86400000],
    ['hour', 3600000], ['minute', 60000], ['second', 1000]];
const relativeTime = new Intl.RelativeTimeFormat('en', {numeric: 'always'});
function timeAgo(ms) {
    ms = Math.abs(ms);
    const counts = timeUnits.map(([, size], i) => {
        const count = i === timeUnits.length - 1 ? ms / size : Math.floor(ms / size);
        ms -= count * size;
        return count;
    });
    const first = Math.max(0, counts.findIndex(count => count));
    for (let i = counts.length - 1; i > 0; i--) {
        counts[i] = Math.round(counts[i]);
        const ratio = timeUnits[i - 1][1] / timeUnits[i][1];
        if (counts[i] % ratio === 0 || i > first) {
            counts[i - 1] += counts[i] / ratio;
            counts[i] = 0;
        }
    }
    counts[0] = Math.round(counts[0]);
    const i = counts.findIndex(count => count);
    return i < 0 ? relativeTime.format(-0, 'second') : relativeTime.format(-counts[i], timeUnits[i][0]);
}
$('.last-updated').each((index, item) => {
    $(item).find('span').text(timeAgo(new Date() - new Date($(item).data('submitted'))));
});
// last-updated tooltip
$(function () {
    let lastUpdate = $('li.last-updated[data-toggle="tooltip"]');
    lastUpdate.prop('title', new Date(lastUpdate.data('submitted')).toLocaleString());
    $('[data-toggle="tooltip"]').tooltip({html: true});
});

// Poll the front page and notify stories that newly reach HOT points, off until the user turns it on
const notifyToggle = $('#notify-toggle'), HOT = 10;
if (!('Notification' in window && 'serviceWorker' in navigator && 'showNotification' in ServiceWorkerRegistration.prototype)) {
    notifyToggle.remove();
} else if (notifyToggle.length) {
    const hotStories = doc => $(doc).find('.post-item').filter((i, item) => sortKeys.score(item) >= HOT);
    // Stories are keyed by URL, which survives title edits; those already on screen need no notification
    const notified = new Set(hotStories(document).find('.post-url').map((i, a) => a.getAttribute('href')).get());
    // Read the choice on every use, so turning it off in one tab silences all tabs
    const active = () => localStorage.getItem('notify') === 'on' && Notification.permission === 'granted';
    const render = () => notifyToggle.find('a')
        .attr('title', Notification.permission === 'denied'
            ? 'Notifications are blocked by your browser, allow them in the site settings to get notified'
            : active() ? `You will be notified when a story reaches ${HOT} points, click to stop`
            : `Click to get notified when a story reaches ${HOT} points while this page is open`)
        .find('i').attr('class', active() ? 'fa fa-bell-o' : 'fa fa-bell-slash-o');
    notifyToggle.click(e => {
        e.preventDefault();
        const on = !active();
        localStorage.setItem('notify', on ? 'on' : 'off');
        // Prompts only while undecided, and browsers only prompt from a click
        if (on) Notification.requestPermission().then(render);
        else render();
    });
    // Another tab may change the choice or the permission
    $(window).on('storage focus', render);
    render();
    navigator.serviceWorker.ready.then(registration => setInterval(async () => {
        // Logged at the verbose level, so the console stays quiet unless someone is debugging
        if (!active()) return console.debug('Story poll skipped, notifications are off');
        const html = await fetch(location.pathname, {cache: 'no-store'}).then(response => response.text());
        if (!active()) return;  // Turned off while fetching
        const hot = hotStories(new DOMParser().parseFromString(html, 'text/html'));
        const fresh = hot.filter((i, item) => !notified.has($(item).find('.post-url').attr('href')));
        console.debug(`Story poll found ${hot.length} stories over ${HOT} points, ${fresh.length} to notify`);
        // Phones list each notification apart, and a burst of them may get the site flagged as spam by Chrome.
        // So send a few a round, top ranked first; the rest may come in later rounds
        fresh.slice(0, 3).each((i, item) => {
            $(item).find('[hidden]').remove();  // English originals of a translated page, text() would join them in
            const link = $(item).find('.post-url'), url = link.attr('href'), id = $(item).find('h3').attr('id');
            const comments = $(item).find('.comment a').attr('href');
            registration.showNotification(link.text().trim(), {
                body: $(item).find('.summary-text').text().trim(),
                // The browser already shows the site, the story's picture tells stories apart
                icon: $(item).find('.feature-image img').attr('src'),
                tag: url,  // Tabs polling the same story share one notification
                actions: comments ? [{action: 'comments', title: 'Comments'}] : [],
                data: {
                    // A query unique to the story makes a tab already on this page reload, so a newly listed story shows up
                    page: `${location.pathname}?utm_source=notification&utm_content=${id}#${id}`,
                    comments,
                },
            }).then(() => notified.add(url), console.warn);
        });
    }, 10 * 60 * 1000));
}

// Each translated field of a story is rendered next to its hidden English original, so flipping both swaps languages.
// Only direct children, as a trusted HTML summary may carry lang attributes of its own
$('.original-toggle button').click(function () {
    const showOriginal = $(this).attr('aria-pressed') !== 'true';
    $(this).attr('aria-pressed', showOriginal).closest('.post-item')
        .find('.post-url > [lang], .post-summary > [lang]').prop('hidden', (i, hidden) => !hidden);
});

// feature-image modal
function PreviewImage(src) {
    $('#img-preview-modal img').attr('src', src);
    $('#img-preview-modal').modal();
}

$('.post-item .post-summary .feature-image').click(function (e) {
    PreviewImage($('img', this).attr('src'));
    return false;
});

// Our copies of feature images expire, so fall back to the original, and drop the image if that is gone too
function imageFallBack() {
    const img = $(this);
    img.data('original') ? img.closest('.feature-image').remove() : img.data('original', true).attr('src', this.alt);
}
$('.feature-image img').on('error', imageFallBack).filter((i, img) => img.complete && !img.naturalWidth).each(imageFallBack);
// Load feature-image later
setTimeout(() => {
    $('.post-item img').attr('loading', 'eager');
}, 30 * 1000);
// Flip the Share menu leftwards when it would run off the right edge, as on phones
$('.share-icon').on('shown.bs.dropdown', function () {
    const menu = $('.dropdown-menu', this).removeClass('dropdown-menu-right');
    menu.toggleClass('dropdown-menu-right', menu[0].getBoundingClientRect().right > document.documentElement.clientWidth);
});

// Copy a story as its title, as shown, over its link, flashing the result on the Share toggle.
// The click goes on to close the menu. Without a usable clipboard, e.g. denied or missing, the text is left to copy by hand
$('.share-icon .copy-link').click(function (e) {
    e.preventDefault();
    const text = `${$(this).closest('.post-item').find('.post-url')[0].innerText.trim()}\n${this.href}`;
    const label = $(this).closest('.share-icon').find('[data-toggle] > span');
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => {
        clearTimeout(label.data('timer'));
        label.text(`${this.dataset.copied} ✓`).data('timer', setTimeout(() => label.text('Share'), 1500));
    }, () => prompt('', text));
});

// Share a story as an image card, laid out at a fixed width and rendered sharp for phones.
// Archives generated before the Share menu still carry a plain Share link
$('.share-icon .share-image, .share-icon:not(.dropdown) > a').click(function (e) {
    e.preventDefault();
    if (!window.QRCode || !window.modernScreenshot) return;  // Loaded async, so they may be late or blocked
    const card = $(this).closest('.post-item').clone().addClass('share-card').appendTo('body');
    const time = card.find('.last-updated');
    time.text(time.data('submitted').slice(0, 10));  // A relative time goes stale in an image
    const qrcode = $('<div>');
    new QRCode(qrcode[0], {text: this.href, width: 64, height: 64, correctLevel: QRCode.CorrectLevel.L});
    card.append($('<footer class="share-footer">').append(`<span>${$('.navbar-brand').text()}<br>${this.origin}</span>`, qrcode));
    // Drop images the renderer cannot fetch, e.g. favicons without CORS, before they break the layout
    const fetchable = img => fetch(img.src).then(r => r.ok, () => false).then(ok => ok || img.remove());
    Promise.all(card.find('img').get().map(fetchable)).then(() => modernScreenshot.domToPng(card[0], {
        scale: 2,
        backgroundColor: getComputedStyle(document.body).backgroundColor,
        timeout: 3000,
    })).then(PreviewImage).finally(() => card.remove());
});

// Site search over the AI Search index of the pages. Each query is billed, so one is only sent on Enter
const searchModal = $('#search-modal');
if (searchModal.length) {
    const form = searchModal.find('form'), input = form.find('input'), status = searchModal.find('.search-status'),
        results = searchModal.find('.search-results'), {endpoint, lang, site} = form.data();
    const cache = new Map();
    let controller;

    // Open the connection while the user heads for the search, so a slow network does not add it to the first query
    const warmUp = () => $('<link rel="preconnect" crossorigin>').attr('href', endpoint).appendTo('head');
    $('#search-toggle').one('mouseenter focusin touchstart', warmUp);
    searchModal.one('show.bs.modal', warmUp);

    // What had the focus before the search opened, and a story on this very page to jump to once it closes
    let opener, target;
    // Opening is local, so the click answers at once whatever the network. Until Bootstrap loads the link searches
    // with Google, and as dialogs cannot stack, none opens over another, e.g. the image preview
    const open = e => {
        if (!$.fn.modal) return;
        e.preventDefault();
        if ($('body').hasClass('modal-open')) return;
        opener = document.activeElement;
        searchModal.modal('show');
    };
    // The title names the Mac shortcut, other systems use Ctrl
    if (!/Mac|iPhone|iPad/.test(navigator.platform)) {
        $('#search-toggle a').attr('title', (i, title) => title.replace('⌘K', 'Ctrl+K'));
    }
    $('#search-toggle').click(open);
    $(document).keydown(e => {
        if (e.key === 'k' && (e.metaKey || e.ctrlKey)) open(e);
    });
    searchModal.on('shown.bs.modal', () => input.trigger('focus').select());
    // The modal locks scrolling, so the jump waits for it to close. A story hidden by the Top N filter shows all again
    searchModal.on('hidden.bs.modal', () => {
        if (!target) return opener.focus();
        if ($(document.getElementById(target)).closest('article').is(':hidden')) applyAndRenderFilter(-1);
        location.hash = target;
        target = null;
    });
    status.text('Press Enter to search all archived stories');

    form.submit(e => {
        e.preventDefault();
        search(input.val().trim());
    });
    status.on('click', '.search-retry', e => {
        e.preventDefault();
        search(input.val().trim());
    });
    results.on('click', 'a', function (e) {
        if (this.pathname !== location.pathname) return;
        e.preventDefault();
        target = decodeURIComponent(this.hash.slice(1));
        searchModal.modal('hide');
    });

    async function search(query) {
        if (!query) return;
        if (controller) controller.abort();  // A newer query wins
        const current = controller = new AbortController(), timer = setTimeout(() => current.abort(), 15000);
        results.attr('aria-busy', true);
        status.html(`<i class="fa fa-spinner fa-spin" aria-hidden="true"></i> Searching…`);
        try {
            if (!cache.has(query)) cache.set(query, await fetchStories(query, current.signal));
            render(cache.get(query), query);
        } catch (err) {
            if (current !== controller) return;  // Superseded, the newer query renders
            console.warn('Search failed', err);
            const web = `https://www.google.com/search?q=${encodeURIComponent(`site:${site} ${query}`)}`;
            status.html(`Search failed, <a href="#" class="search-retry">try again</a> or <a href="${web}" target="_blank">search with Google</a>`);
        } finally {
            clearTimeout(timer);
            if (current === controller) results.removeAttr('aria-busy');
        }
    }

    async function fetchStories(query, signal) {
        const response = await fetch(`${endpoint}/search`, {
            method: 'POST',
            // A JSON body sent as plain text needs no CORS preflight, which saves a round trip on slow networks
            headers: {'Content-Type': 'text/plain;charset=UTF-8'},
            body: JSON.stringify({
                messages: [{role: 'user', content: query}],
                // Each language has its own pages, and Chinese ones are named zh
                ai_search_options: {retrieval: {max_num_results: 10, filters: {filename: lang === 'zh' ? 'zh' : {$ne: 'zh'}}}},
            }),
            signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const {result} = await response.json();
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean), seen = new Set(), stories = [];
        const hit = story => terms.some(term => `${story.title} ${story.summary}`.toLowerCase().includes(term));
        for (const chunk of result.chunks) {
            // A chunk holds a few stories, those with the words searched for are what matched it
            const parsed = parseStories(chunk.text), hits = parsed.filter(hit);
            // The front page repeats stories of the archives, and a story can span chunks
            for (const story of hits.length ? hits : parsed.slice(0, 1)) {
                if (!seen.has(story.url)) stories.push(story);
                seen.add(story.url);
            }
        }
        // Stories with the words searched for go first, the rest only matched in meaning. The sort is stable
        return stories.sort((a, b) => hit(b) - hit(a));
    }

    // Pages are indexed as Markdown, a story starts at its title heading. Text before the first heading is
    // the end of a story cut off by the chunking, and a story without its permalink cannot be linked to.
    // The permalink is the first link to a daily page of this site, a link of the story elsewhere may look alike
    const permalinkPattern = new RegExp(`\\]\\((https?://${site.replaceAll('.', '\\.')}/daily/(\\d{4}-\\d{2}-\\d{2})/(?:zh)?#([^)\\s]+))\\)`);
    function parseStories(markdown) {
        return markdown.split(/^### /m).slice(1).map(block => {
            const heading = block.split('\n')[0].match(/^\[(.*)\]\((\S+)\)\s*$/);
            const permalink = block.match(permalinkPattern);
            if (!heading || !permalink) return null;
            const url = new URL(permalink[1]), slug = decodeURIComponent(permalink[3]);
            // The meta line, with links to HN, and the Share menu and image come first, then the summary, the translated
            // one before its English original. Summaries quoted from a page may carry links of their own
            const summary = block.split(/\n\s*\n/).slice(1).map(p => p.trim())
                .find(p => p && !/\]\(https:\/\/news\.ycombinator\.com\/|^\* |^\[? *!\[/.test(p)) || '';
            return {
                title: shownTitle(plain(heading[1]), slug),
                url: url.pathname + url.hash,  // Stay on this origin, e.g. a local preview
                date: permalink[2],
                score: (block.match(/^\s*(\d+) \[/m) || [])[1],
                comments: (block.match(/\[ (\d+) \]\(https:\/\/news\.ycombinator\.com\/item/) || [])[1],
                host: hostOf(heading[2]),
                summary: plain(summary),
            };
        }).filter(Boolean);
    }

    const plain = markdown => markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim();
    const squash = s => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
    const hostOf = href => {
        try {
            return new URL(href).hostname.replace(/^www\./, '');
        } catch (e) {
            return '';
        }
    };

    // A translated title runs into its hidden English original, which is what the slug is made of.
    // What precedes the original is the translation, unless it is only punctuation like an opening quote
    function shownTitle(title, slug) {
        const original = squash(slug);
        for (let i = title.length - 1; i > 0; i--) {
            if (squash(title.slice(i)) !== original) continue;
            const translated = title.slice(0, i).trim();
            return /[\p{L}\p{N}]/u.test(translated) ? translated : title;
        }
        return title;
    }

    const escapeHtml = s => $('<div>').text(s).html();
    // Words searched for are marked. The raw text is split at them, so a match never cuts into an escaped character
    const highlight = (s, query) => s
        .split(new RegExp(`(${query.split(/\s+/).map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i'))
        .map((part, i) => i % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join('');

    function render(stories, query) {
        status.text(stories.length ? '' : 'No stories found');
        results.html(stories.map(story => `
            <li><a href="${escapeHtml(story.url)}">
                <span class="search-result-title">${highlight(story.title, query)}</span>
                <span class="search-result-meta">
                    <span><i class="fa fa-calendar-o"></i> ${story.date}</span>
                    ${story.score ? `<span><i class="fa fa-chevron-up"></i> ${story.score}</span>` : ''}
                    ${story.comments ? `<span><i class="fa fa-comments"></i> ${story.comments}</span>` : ''}
                    ${story.host ? `<span>${escapeHtml(story.host)}</span>` : ''}
                </span>
                <span class="search-result-summary">${highlight(story.summary, query)}</span>
            </a></li>`).join(''));
    }
}
