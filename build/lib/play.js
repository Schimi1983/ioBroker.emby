"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REPEAT_MODES = exports.MAX_QUEUE = exports.MAX_IDS_PER_REQUEST = exports.PLAY_TYPES = exports.SHUFFLE_TYPES = exports.SEARCH_TYPES = void 0;
exports.isItemId = isItemId;
exports.bestMatch = bestMatch;
exports.entriesQuery = entriesQuery;
exports.shuffled = shuffled;
exports.playSteps = playSteps;
exports.mergePlaylists = mergePlaylists;
exports.playlistStates = playlistStates;
exports.findPlaylist = findPlaylist;
exports.repeatValue = repeatValue;
/** Item types searched by `command.playTitle`. */
exports.SEARCH_TYPES = 'Movie,Series,Episode,Audio,MusicAlbum,MusicArtist,MusicVideo,Video,Playlist';
/** Item types searched by `command.playShuffled`. */
exports.SHUFFLE_TYPES = 'Playlist,MusicAlbum,MusicArtist,Series,Season,BoxSet';
/** Item types searched per play command (state id below the device). */
exports.PLAY_TYPES = {
    'command.playTitle': exports.SEARCH_TYPES,
    'command.playPlaylist': 'Playlist',
    'command.playAlbum': 'MusicAlbum',
    'command.playArtist': 'MusicArtist',
    'command.playShuffled': exports.SHUFFLE_TYPES,
};
/** Most item ids per request; the ids are part of the URL. */
exports.MAX_IDS_PER_REQUEST = 200;
/** Most entries of an album or artist that are queued. */
exports.MAX_QUEUE = 1000;
/**
 * True if a value written to a play command is an Emby item id (numeric) instead of a name.
 *
 * @param term value of the state
 */
function isItemId(term) {
    return /^\d+$/.test(term) || /^[0-9a-f]{32}$/i.test(term);
}
/**
 * Best match of a search: the item whose name equals the search text, otherwise the first result.
 *
 * @param items search results of the server
 * @param term search text
 */
function bestMatch(items, term) {
    const lower = term.trim().toLowerCase();
    return items.find(i => (i.Name ?? '').toLowerCase() === lower) ?? items[0];
}
// The server expands an album or artist id to its songs itself, but sorts them by name (tested with Emby
// 4.10.2: an artist started with the alphabetically first song). Albums and artists are therefore expanded
// by the adapter in track order. Playlists keep their order on the server and are sent as they are.
/**
 * Query for the entries of an item in playing order.
 *
 * @param item item found for a play command
 * @returns query parameters for `GET /Items`, undefined if the item id can be sent as it is
 */
function entriesQuery(item) {
    const base = { Recursive: 'true', IncludeItemTypes: 'Audio', Limit: String(exports.MAX_QUEUE) };
    switch (item.Type) {
        case 'MusicAlbum':
            return { ...base, ParentId: item.Id, SortBy: 'ParentIndexNumber,IndexNumber,SortName' };
        case 'MusicArtist':
            // not by ProductionYear first: the year is read per song, songs of one album could be torn apart
            return { ...base, ArtistIds: item.Id, SortBy: 'Album,ParentIndexNumber,IndexNumber,SortName' };
        default:
            return undefined;
    }
}
/**
 * Shuffles a copy of a list (Fisher-Yates).
 *
 * @param list entries
 * @param random random source in [0, 1), replaceable for tests
 */
function shuffled(list, random = Math.random) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}
// The item ids are part of the URL, so long lists are sent as PlayNow for the first part and PlayLast for
// the rest. A short list is shuffled by the server (PlayShuffle); a long list is shuffled here because the
// server would only shuffle within each part.
/**
 * Splits a play command into requests.
 *
 * @param ids entry ids in playing order
 * @param shuffle play in random order
 * @param random random source, replaceable for tests
 * @returns requests in sending order (empty if there is nothing to play)
 */
function playSteps(ids, shuffle, random = Math.random) {
    if (ids.length === 0) {
        return [];
    }
    if (ids.length <= exports.MAX_IDS_PER_REQUEST) {
        return [{ command: shuffle ? 'PlayShuffle' : 'PlayNow', ids: [...ids] }];
    }
    const list = shuffle ? shuffled(ids, random) : [...ids];
    const steps = [];
    for (let i = 0; i < list.length; i += exports.MAX_IDS_PER_REQUEST) {
        steps.push({ command: i === 0 ? 'PlayNow' : 'PlayLast', ids: list.slice(i, i + exports.MAX_IDS_PER_REQUEST) });
    }
    return steps;
}
// Playlists belong to a user. The adapter has no user of its own (API key), so the list is collected for
// every user and merged; a playlist shared with several users appears once.
/**
 * Merges the playlists of several users (deduplicated by id, sorted by name).
 *
 * @param lists playlists per user
 */
function mergePlaylists(lists) {
    const byId = new Map();
    for (const list of lists) {
        for (const item of list) {
            if (!item?.Id || byId.has(item.Id)) {
                continue;
            }
            byId.set(item.Id, {
                id: item.Id,
                name: (item.Name ?? '').trim() || item.Id,
                ...(typeof item.ChildCount === 'number' ? { count: item.ChildCount } : {}),
            });
        }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}
/**
 * Value list for `common.states` (name → name), so VIS and admin offer the playlists for selection.
 *
 * @param list playlists
 */
function playlistStates(list) {
    const states = {};
    for (const p of list) {
        if (!(p.name in states)) {
            states[p.name] = p.name;
        }
    }
    return states;
}
/**
 * Finds a playlist by id or name (case-insensitive).
 *
 * @param list playlists
 * @param term id or name
 */
function findPlaylist(list, term) {
    const t = term.trim().toLowerCase();
    if (!t) {
        return undefined;
    }
    return list.find(p => p.id.toLowerCase() === t) ?? list.find(p => p.name.toLowerCase() === t);
}
/** Repeat modes of the server, index = value of `media.repeat`. */
exports.REPEAT_MODES = ['RepeatNone', 'RepeatAll', 'RepeatOne'];
/**
 * Value of `media.repeat` for a repeat mode reported by the server.
 *
 * @param mode RepeatMode of the play state
 * @returns 0 = off, 1 = all, 2 = one; null if unknown
 */
function repeatValue(mode) {
    const i = exports.REPEAT_MODES.indexOf(mode);
    return i >= 0 ? i : null;
}
//# sourceMappingURL=play.js.map