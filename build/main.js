"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const node_crypto_1 = require("node:crypto");
const utils = __importStar(require("@iobroker/adapter-core"));
const play_1 = require("./lib/play");
const names_1 = require("./lib/names");
const progress_1 = require("./lib/progress");
/** Delay before the first new connection attempt; doubled on every failed attempt up to RECONNECT_MAX_MS. */
const RECONNECT_MIN_MS = 5_000;
/** Longest delay between two connection attempts. */
const RECONNECT_MAX_MS = 60_000;
/** Interval for client KeepAlive messages if the server does not request one. */
const DEFAULT_KEEPALIVE_MS = 30_000;
/** Lower limit for the poll interval. */
const MIN_POLL_SECONDS = 5;
/** One day in ms. */
const DAY_MS = 24 * 60 * 60 * 1000;
/** Timeout for REST calls to the server. */
const HTTP_TIMEOUT_MS = 10_000;
/** Interval for reading the server information (version, update, restart). */
const SERVER_INFO_INTERVAL_MS = 10 * 60_000;
/** Interval in which the playback position is counted on between two reports of the server. */
const PROGRESS_INTERVAL_MS = 1000;
/** Device ids matching this pattern are used as object id directly, all others are hashed. */
const PLAIN_DEVICE_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** Ids of the adapter's own channels; a device must never get one of them. */
const RESERVED_IDS = new Set(['info', 'server']);
/**
 * Roles corrected in 3.1.0 to the official ioBroker state roles, by state id below the device. Objects of clients
 * that are not connected at start are updated by updateStoredRoles(), the others by createDeviceObjects().
 */
const ROLE_UPDATES = {
    'command.play': 'button.play',
    'command.pause': 'button.pause',
    'media.genres': 'media.genre',
    'media.year': 'media.date',
    'media.type': 'text',
    'media.description': 'text',
    'media.endtime': 'text',
    'media.tags': 'text',
    'media.agerating': 'text',
    'media.originaltitle': 'text',
    'media.backdropimage': 'text',
    'media.rating': 'value',
    'media.ratio': 'value',
    'posters.main': 'media.cover',
    'posters.season': 'text.url',
    'posters.episode': 'text.url',
};
/** Valid values of common.type; versions <= 1.3.0 created buttons with type "button" */
const STATE_TYPES = new Set(['number', 'string', 'boolean', 'array', 'object', 'mixed', 'json']);
/**
 * Simple remote commands: state id below `<session>.` → REST path below `/Sessions/<session>/`.
 */
const SIMPLE_COMMANDS = {
    'command.toggleplay': 'Playing/PlayPause',
    'command.play': 'Playing/Unpause',
    'command.pause': 'Playing/Pause',
    'command.mute': 'Command/Mute',
    'command.unmute': 'Command/Unmute',
    'command.togglemute': 'Command/ToggleMute',
    'command.goHome': 'Command/GoHome',
    'command.goToSearch': 'Command/GoToSearch',
    'command.back': 'Command/Back',
    'command.stop': 'Playing/Stop',
    'command.next': 'Playing/NextTrack',
    'command.previous': 'Playing/PreviousTrack',
    'command.forward': 'Playing/FastForward',
    'command.rewind': 'Playing/Rewind',
};
/** Buttons sent as general command: state id below `<session>.` → command name. */
const GENERAL_BUTTONS = {
    'command.volumeUp': 'VolumeUp',
    'command.volumeDown': 'VolumeDown',
};
/** States below the media channel that can be written to change the playback mode. */
const MODE_STATES = new Set(['media.repeat', 'media.shuffle']);
/**
 * Valid common.type for an object written by an older version: versions <= 1.3.0 used the type "button".
 *
 * @param type current common.type
 * @param role common.role
 */
function validType(type, role) {
    if (STATE_TYPES.has(String(type))) {
        return type;
    }
    return String(role).startsWith('button') ? 'boolean' : 'mixed';
}
/**
 * Builds a read-only state definition.
 *
 * @param name name
 * @param type common.type
 * @param role role
 */
function roState(name, type, role = 'state') {
    return { type: 'state', common: { name: (0, names_1.tr)(name), role, type, read: true, write: false }, native: {} };
}
/**
 * Builds a button definition.
 *
 * @param name name
 * @param role button role (see ioBroker state roles, e.g. button.stop)
 */
function button(name, role = 'button') {
    return { type: 'state', common: { name: (0, names_1.tr)(name), role, type: 'boolean', read: false, write: true }, native: {} };
}
/**
 * Object name for log messages. The adapter writes plain strings, but common.name may be translated.
 *
 * @param name common.name
 */
function nameOf(name) {
    return typeof name === 'string' ? name : JSON.stringify(name);
}
/**
 * Formats the expected end time as HH:MM.
 *
 * @param msFromNow remaining playback time in ms
 */
function formatEndTime(msFromNow) {
    const end = new Date(Date.now() + msFromNow);
    return `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
}
class EmbyAdapter extends utils.Adapter {
    connection = null;
    stopping = false;
    retryTimer = null;
    /** Failed connection attempts since the last successful connection (0 = connected or first attempt). */
    reconnectAttempts = 0;
    keepAliveTimer = null;
    pollTimer = null;
    serverInfoTimer = null;
    /** Device key → duration of the current item in ticks (needed for command.seek in %). */
    durationOf = new Map();
    /** Serialises processing of Sessions messages so slow object creation cannot overlap. */
    sessionQueue = Promise.resolve();
    /** Device key → signature (name, remote control, supported commands) of the objects created during this run. */
    createdDevices = new Map();
    /** Device keys reported by the server in the last Sessions message. */
    activeDevices = new Set();
    /** Device key → current Emby session id (needed for the REST commands). */
    sessionOf = new Map();
    /** Device key → user logged in on the client (library permissions for play commands). */
    userOf = new Map();
    /** Sessions of ioBroker connections already checked for objects created by versions <= 2.x */
    checkedOwnSessions = new Set();
    initialSessionsLoaded = false;
    /** Device key → playback position, counted on locally between two reports of the server. */
    progress = new Map();
    /** Device keys whose objects have command.seek (clients with remote control). */
    seekable = new Set();
    progressTimer = null;
    /** Playlists of all users, loaded on connect and with the server information. */
    playlists = [];
    /** Value list of command.playPlaylist as written last (JSON), '' = not yet loaded. */
    playlistStatesJson = '';
    /** API key, resolved once at start (see migratePlainApiKey). */
    apiKey = '';
    laststates = {};
    timeoutplays = {};
    timeoutstates = {};
    timeoutstarted = {};
    constructor(options = {}) {
        super({ ...options, name: 'emby' });
        this.on('ready', () => {
            this.onReady().catch(e => this.log.error(`Startup failed: ${e.message}`));
        });
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('objectChange', (id, obj) => this.onObjectChange(id, obj));
        this.on('unload', callback => this.onUnload(callback));
        this.on('message', obj => this.onMessage(obj));
    }
    /** Adapter start. */
    async onReady() {
        await this.setStateAsync('info.connection', false, true);
        // the key is copied once, this.config.apikey is not read again (see migratePlainApiKey)
        this.apiKey = this.config.apikey || '';
        await this.migrateStoredDevices();
        await this.updateStoredRoles();
        if (await this.migratePlainApiKey()) {
            // UpdateConfig() makes the js-controller restart the instance right away; a
            // connection started now would be cut off, and its timers would be created while stopping.
            return;
        }
        if (!this.config.ip || this.config.ip === '0.0.0.0:8096') {
            this.log.error('No server address configured (IP:Port).');
            return;
        }
        if (!this.apiKey) {
            this.log.warn('There is no ApiKey. You can receive information but cannot control clients.');
        }
        this.subscribeStates('*');
        this.subscribeObjects('*');
        this.tryConnect();
        this.startPolling();
    }
    /**
     * Called when the adapter shuts down. The callback has to be called under any circumstances.
     *
     * @param callback done callback
     */
    onUnload(callback) {
        this.stopping = true;
        try {
            this.stopTimers();
            Object.keys(this.timeoutplays).forEach(id => this.clearTimeout(this.timeoutplays[id]));
            if (this.connection) {
                if (this.connection.readyState === WebSocket.OPEN) {
                    this.connection.send(JSON.stringify({ MessageType: 'SessionsStop', Data: '' }));
                }
                this.connection.close();
                this.connection = null;
            }
            void this.setState('info.connection', false, true);
        }
        catch {
            // ignore, we are shutting down anyway
        }
        finally {
            callback();
        }
    }
    /** Stops reconnect, keepalive and poll timers. */
    stopTimers() {
        if (this.retryTimer) {
            this.clearTimeout(this.retryTimer);
            this.retryTimer = null;
        }
        if (this.keepAliveTimer) {
            this.clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
        if (this.pollTimer) {
            this.clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.serverInfoTimer) {
            this.clearInterval(this.serverInfoTimer);
            this.serverInfoTimer = null;
        }
        if (this.progressTimer) {
            this.clearInterval(this.progressTimer);
            this.progressTimer = null;
        }
    }
    /** Base URL of the server for REST calls (honours the SSL option), e.g. http://192.168.0.100:8096 */
    baseUrl() {
        return `${this.config.isSSL ? 'https' : 'http'}://${this.config.ip}`;
    }
    /**
     * Sends a request to the server. The API key is sent as header, never in the URL,
     * so it cannot end up in logs.
     *
     * @param method HTTP method
     * @param path path below the server root, e.g. `Sessions/<id>/Playing/Pause`
     * @param body JSON body
     * @returns response (status 2xx)
     */
    async apiRequest(method, path, body) {
        const res = await fetch(`${this.baseUrl()}/${path}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                'X-Emby-Token': this.apiKey,
                // same DeviceId as the WebSocket, otherwise the server registers every REST call as an extra client
                'X-Emby-Authorization': `MediaBrowser Client="ioBroker", Device="ioBroker", DeviceId="${this.ownDeviceId()}", Version="${this.version}"`,
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        return res;
    }
    /**
     * Sends a POST request to the server.
     *
     * @param path path below the server root
     * @param body JSON body
     */
    async apiPost(path, body) {
        await this.apiRequest('POST', path, body);
    }
    /**
     * Sends a GET request and returns the JSON answer.
     *
     * @param path path below the server root
     * @param query query parameters
     */
    async apiGet(path, query) {
        const q = query ? `?${new URLSearchParams(query).toString()}` : '';
        const res = await this.apiRequest('GET', `${path}${q}`);
        return (await res.json());
    }
    /**
     * Queues a list of sessions for processing (WebSocket push or REST poll).
     *
     * @param data session list
     */
    queueSessions(data) {
        const list = Array.isArray(data) ? data : [];
        this.sessionQueue = this.sessionQueue
            .then(() => this.handleSessions(list))
            .catch(err => this.log.warn(`Error processing sessions: ${err.message}`));
    }
    /**
     * Reads the current sessions via REST and runs the device cleanup afterwards. Needs an API key.
     *
     * @param quiet log failures only on debug level (periodic poll)
     */
    async refreshSessions(quiet = false) {
        if (!this.apiKey) {
            return;
        }
        try {
            const res = await this.apiRequest('GET', 'Sessions');
            this.queueSessions(await res.json());
            this.sessionQueue = this.sessionQueue
                .then(() => this.cleanupDevices())
                .catch(err => this.log.warn(`Error during device cleanup: ${err.message}`));
        }
        catch (e) {
            this.log[quiet ? 'debug' : 'warn'](`Could not read sessions: ${e.message}`);
        }
    }
    /**
     * Reads the device ids registered on the server (Dashboard > Devices).
     *
     * @returns device ids, null if unknown (request failed or empty list)
     */
    async getRegisteredDeviceIds() {
        try {
            const res = await this.apiRequest('GET', 'Devices');
            const data = (await res.json());
            const items = Array.isArray(data) ? data : data && Array.isArray(data.Items) ? data.Items : [];
            const ids = new Set();
            for (const item of items) {
                // Emby: ReportedDeviceId = DeviceId of the session, Id = internal number; Jellyfin: Id
                for (const id of [item.ReportedDeviceId, item.Id]) {
                    if (id !== undefined && id !== null && id !== '') {
                        ids.add(String(id));
                    }
                }
            }
            // an empty list is treated as unknown so a server problem can never wipe all devices
            return ids.size > 0 ? ids : null;
        }
        catch (e) {
            this.log.debug(`Could not read devices: ${e.message}`);
            return null;
        }
    }
    /** Device objects of all sessions below the adapter namespace. */
    async getSessionDevices() {
        const view = await this.getObjectViewAsync('system', 'device', {
            startkey: `${this.namespace}.`,
            endkey: `${this.namespace}.香`,
        });
        return view.rows.map(row => ({ sid: row.id.substring(this.namespace.length + 1), obj: row.value }));
    }
    /**
     * Removes the objects of inactive clients according to the cleanup settings:
     * clients deleted in the Emby dashboard and/or clients without activity for the configured days.
     * Sessions the server currently reports are never touched.
     */
    async cleanupDevices() {
        const removeDeleted = this.config.removeDeletedDevices !== false;
        const days = Number(this.config.removeInactiveDays) || 0;
        if (!removeDeleted && days <= 0) {
            return;
        }
        const registered = removeDeleted ? await this.getRegisteredDeviceIds() : null;
        for (const { sid, obj } of await this.getSessionDevices()) {
            if (this.activeDevices.has(sid)) {
                continue;
            }
            const deviceId = obj?.native?.deviceId || '';
            const name = obj?.common ? obj.common.name : sid;
            let reason = '';
            if (registered && deviceId && !registered.has(deviceId)) {
                reason = 'it was removed in Emby';
            }
            else if (days > 0) {
                const last = await this.getLastActivity(sid);
                if (last > 0 && Date.now() - last > days * DAY_MS) {
                    reason = `it was inactive for more than ${days} days`;
                }
            }
            if (reason) {
                this.log.info(`Removing objects of client "${nameOf(name)}" (${sid}) because ${reason}`);
                await this.deleteDeviceObjects(sid);
            }
        }
    }
    /**
     * Time of the last activity of a session from its states.
     *
     * @param sid session id
     * @returns timestamp in ms, 0 if unknown
     */
    async getLastActivity(sid) {
        const last = await this.getStateAsync(`${sid}.info.lastActivity`);
        if (last && typeof last.val === 'number' && last.val > 0) {
            return last.val;
        }
        // objects of older versions: time the session went offline
        const online = await this.getStateAsync(`${sid}.info.online`);
        return online && online.val === false ? online.lc || online.ts || 0 : 0;
    }
    /**
     * Forgets sessions whose objects were deleted (e.g. by the user in admin), so they are
     * recreated completely on the next update instead of writing states without objects.
     *
     * @param id full object id
     * @param obj new object, null if deleted
     */
    onObjectChange(id, obj) {
        if (obj || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        const sid = id.substring(this.namespace.length + 1).split('.')[0];
        if (sid === 'info') {
            return;
        }
        if (this.createdDevices.delete(sid)) {
            this.log.debug(`Objects of device ${sid} were deleted`);
        }
        // a deleted device that is no longer active must not be recreated by markDeviceOffline
        this.activeDevices.delete(sid);
        delete this.laststates[sid];
    }
    /**
     * Handles commands written by the user.
     *
     * @param id full state id
     * @param state new state
     */
    onStateChange(id, state) {
        if (!id || !state || state.ack) {
            return;
        }
        this.handleCommand(id.substring(this.namespace.length + 1), state).catch(e => this.log.warn(`Command ${id} failed: ${e.message}`));
    }
    /**
     * Executes a command for a client.
     *
     * @param id state id without namespace
     * @param state new state
     */
    async handleCommand(id, state) {
        const mode = id.substring(id.indexOf('.') + 1);
        if (MODE_STATES.has(mode)) {
            await this.setPlaybackMode(id, mode, state);
            return;
        }
        if (id.startsWith('info.') || id.includes('.info.') || id.includes('.media.') || id.includes('.posters.')) {
            // read-only data written by the user: confirm the value as before
            await this.setStateAsync(id, state.val, true);
            return;
        }
        if (id === 'server.refreshLibrary') {
            if (!this.apiKey) {
                this.log.warn('No API key configured, commands cannot be sent.');
                return;
            }
            await this.apiPost('Library/Refresh');
            await this.setStateAsync(id, state.val, true);
            return;
        }
        if (id.startsWith('server.')) {
            await this.setStateAsync(id, state.val, true);
            return;
        }
        const key = id.substring(0, id.indexOf('.'));
        const cmd = id.substring(key.length + 1);
        if (!key || !cmd.startsWith('command.')) {
            this.log.info(`Not supported command: ${id}`);
            return;
        }
        if (!this.apiKey) {
            this.log.warn('No API key configured, commands cannot be sent.');
            return;
        }
        const sessionId = this.sessionOf.get(key);
        if (!sessionId) {
            this.log.warn(`Command ${cmd} not sent: client ${key} is not connected to the server`);
            return;
        }
        const base = `Sessions/${encodeURIComponent(sessionId)}`;
        if (cmd === 'command.forward' || cmd === 'command.rewind') {
            const now = Date.now();
            const prev = this.progress.get(key);
            const next = prev && (0, progress_1.skipProgress)(prev, now, cmd === 'command.forward' ? progress_1.SKIP_FORWARD_SEC : -progress_1.SKIP_BACK_SEC);
            if (next) {
                const ticks = Math.round(next.baseSec * progress_1.TICKS_PER_SECOND);
                await this.apiPost(`${base}/Playing/Seek?SeekPositionTicks=${ticks}`, {
                    Command: 'Seek',
                    SeekPositionTicks: ticks,
                });
                this.progress.set(key, next);
                await this.writeProgress(key, now);
                await this.setStateAsync(id, state.val, true);
                return;
            }
        }
        if (SIMPLE_COMMANDS[cmd]) {
            await this.apiPost(`${base}/${SIMPLE_COMMANDS[cmd]}`);
            await this.setStateAsync(id, state.val, true);
            return;
        }
        if (GENERAL_BUTTONS[cmd]) {
            await this.apiPost(`${base}/Command`, { Name: GENERAL_BUTTONS[cmd], Arguments: {} });
            await this.setStateAsync(id, state.val, true);
            return;
        }
        if (play_1.PLAY_TYPES[cmd]) {
            await this.playCommand(key, sessionId, cmd, state.val);
            await this.setStateAsync(id, '', true);
            return;
        }
        const text = state.val === null || state.val === undefined ? '' : String(state.val);
        switch (cmd) {
            case 'command.message':
                await this.apiPost(`${base}/Message`, { Header: 'ioBroker', Text: text, TimeoutMs: 5000 });
                await this.setStateAsync(id, '', true);
                break;
            case 'command.dialog': {
                const sep = text.indexOf('|');
                const body = sep !== -1
                    ? { Header: text.substring(0, sep), Text: text.substring(sep + 1) }
                    : { Header: 'ioBroker', Text: text };
                await this.apiPost(`${base}/Message`, body);
                await this.setStateAsync(id, '', true);
                break;
            }
            case 'command.seek': {
                const percent = Number(state.val);
                const duration = this.durationOf.get(key) || 0;
                if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
                    this.log.warn(`Invalid position "${String(state.val)}", expected 0-100 %`);
                    return;
                }
                if (!duration) {
                    this.log.warn(`Command seek not sent: nothing with a known duration is playing on ${key}`);
                    return;
                }
                const ticks = Math.round((duration * percent) / 100);
                // Emby reads the position from the body, Jellyfin from the query
                await this.apiPost(`${base}/Playing/Seek?SeekPositionTicks=${ticks}`, {
                    Command: 'Seek',
                    SeekPositionTicks: ticks,
                });
                await this.setStateAsync(id, Math.round(percent * 10) / 10, true);
                break;
            }
            case 'command.generalCommand': {
                let command;
                try {
                    command = JSON.parse(text);
                }
                catch {
                    this.log.warn(`Invalid JSON for generalCommand: ${text}`);
                    return;
                }
                if (!command || typeof command.Name !== 'string' || !command.Name) {
                    this.log.warn('generalCommand needs at least {"Name": "..."}');
                    return;
                }
                const args = {};
                if (command.Arguments && typeof command.Arguments === 'object') {
                    for (const [k, v] of Object.entries(command.Arguments)) {
                        args[k] = String(v);
                    }
                }
                await this.apiPost(`${base}/Command`, { Name: command.Name, Arguments: args });
                await this.setStateAsync(id, '', true);
                break;
            }
            case 'command.volume': {
                const volume = Math.round(Number(state.val));
                if (!Number.isFinite(volume) || volume < 0 || volume > 100) {
                    this.log.warn(`Invalid volume "${String(state.val)}", expected 0-100`);
                    return;
                }
                await this.apiPost(`${base}/Command`, { Name: 'SetVolume', Arguments: { Volume: String(volume) } });
                await this.setStateAsync(id, volume, true);
                break;
            }
            default:
                this.log.info(`Not supported command: ${cmd} | ${id}`);
                break;
        }
    }
    /**
     * Sets repeat (media.repeat) or shuffle (media.shuffle) of a client.
     *
     * @param id state id without namespace
     * @param mode media.repeat or media.shuffle
     * @param state new state
     */
    async setPlaybackMode(id, mode, state) {
        const key = id.substring(0, id.indexOf('.'));
        const sessionId = this.sessionOf.get(key);
        if (!this.apiKey || !sessionId) {
            this.log.warn(`${mode} not sent: ${!this.apiKey ? 'no API key configured' : `client ${key} is not connected`}`);
            return;
        }
        const base = `Sessions/${encodeURIComponent(sessionId)}`;
        if (mode === 'media.repeat') {
            const value = Number(state.val);
            const repeat = play_1.REPEAT_MODES[value];
            if (!Number.isInteger(value) || !repeat) {
                this.log.warn(`Invalid repeat mode "${String(state.val)}", expected 0 (off), 1 (all) or 2 (one)`);
                return;
            }
            await this.apiPost(`${base}/Command`, { Name: 'SetRepeatMode', Arguments: { RepeatMode: repeat } });
        }
        else {
            const shuffle = state.val === true || state.val === 'true' || state.val === 1;
            await this.apiPost(`${base}/Command`, { Name: 'SetShuffle', Arguments: { Shuffle: String(shuffle) } });
        }
        // the client reports the new mode with its next progress report, the state follows from there
    }
    /**
     * Finds an item and sends it to a client (command.playTitle, playPlaylist, playAlbum, playArtist, playShuffled).
     *
     * @param key device key
     * @param sessionId current session id of the client
     * @param cmd command state below the device
     * @param val name or item id written to the state
     */
    async playCommand(key, sessionId, cmd, val) {
        const term = typeof val === 'string' ? val.trim() : val === null || val === undefined ? '' : String(val);
        if (!term) {
            return;
        }
        const shuffle = cmd === 'command.playShuffled';
        const userId = this.userOf.get(key);
        const item = await this.resolveItem(cmd, term, userId);
        if (!item) {
            this.log.warn(`${cmd}: nothing found for "${term}"`);
            return;
        }
        const query = (0, play_1.entriesQuery)(item);
        let ids = [item.Id];
        if (query) {
            const res = await this.apiGet('Items', userId ? { ...query, UserId: userId } : query);
            ids = (res?.Items ?? []).map(i => i.Id).filter(Boolean);
        }
        const steps = (0, play_1.playSteps)(ids, shuffle);
        if (steps.length === 0) {
            this.log.warn(`${cmd}: "${item.Name || item.Id}" has no entries`);
            return;
        }
        this.log.info(`${key}: playing "${item.Name || item.Id}"${shuffle ? ' in random order' : ''}`);
        for (const step of steps) {
            const q = new URLSearchParams({ PlayCommand: step.command, ItemIds: step.ids.join(',') });
            await this.apiPost(`Sessions/${encodeURIComponent(sessionId)}/Playing?${q.toString()}`);
        }
    }
    /**
     * Finds the item for a play command: item id, a known playlist or a search on the server.
     *
     * @param cmd command state below the device
     * @param term name or item id
     * @param userId user of the client (library permissions of this user apply)
     */
    async resolveItem(cmd, term, userId) {
        if ((0, play_1.isItemId)(term)) {
            const res = await this.apiGet('Items', {
                Ids: term,
                ...(userId ? { UserId: userId } : {}),
            });
            return res?.Items?.[0] ?? { Id: term, Name: term };
        }
        if (cmd === 'command.playPlaylist' || cmd === 'command.playShuffled') {
            const playlist = (0, play_1.findPlaylist)(this.playlists, term);
            if (playlist) {
                return { Id: playlist.id, Name: playlist.name, Type: 'Playlist' };
            }
        }
        const res = await this.apiGet('Items', {
            SearchTerm: term,
            IncludeItemTypes: play_1.PLAY_TYPES[cmd],
            Recursive: 'true',
            Limit: '10',
            ...(userId ? { UserId: userId } : {}),
        });
        return (0, play_1.bestMatch)(res?.Items ?? [], term);
    }
    /** Loads the playlists of all users, writes server.playlists and the selection list of command.playPlaylist. */
    async refreshPlaylists() {
        if (!this.apiKey || this.stopping) {
            return;
        }
        try {
            const users = await this.apiGet('Users');
            const lists = [];
            for (const user of Array.isArray(users) ? users : []) {
                if (!user?.Id) {
                    continue;
                }
                const res = await this.apiGet(`Users/${encodeURIComponent(user.Id)}/Items`, {
                    IncludeItemTypes: 'Playlist',
                    Recursive: 'true',
                    Fields: 'ChildCount',
                });
                lists.push(res?.Items ?? []);
            }
            this.playlists = (0, play_1.mergePlaylists)(lists);
        }
        catch (e) {
            this.log.debug(`Loading the playlists failed: ${e.message}`);
            return;
        }
        await this.setValue('server.playlists', JSON.stringify(this.playlists));
        const json = JSON.stringify((0, play_1.playlistStates)(this.playlists));
        if (json !== this.playlistStatesJson) {
            this.playlistStatesJson = json;
            for (const key of this.seekable) {
                await this.applyPlaylistStates(key);
            }
        }
    }
    /**
     * Writes the playlists as value list of command.playPlaylist of one client (selection in VIS and admin).
     *
     * @param key device key
     */
    async applyPlaylistStates(key) {
        if (!this.playlistStatesJson) {
            return;
        }
        const id = `${key}.command.playPlaylist`;
        try {
            // extendObject merges common.states: clear first, otherwise deleted playlists would stay
            await this.extendObjectAsync(id, { common: { states: null } });
            await this.extendObjectAsync(id, {
                common: { states: JSON.parse(this.playlistStatesJson) },
            });
        }
        catch (e) {
            this.log.debug(`Updating the playlist selection of ${key} failed: ${e.message}`);
        }
    }
    /**
     * Writes elapsed time and position of a client from its progress.
     *
     * @param key device key
     * @param now local time (ms)
     */
    async writeProgress(key, now) {
        const p = this.progress.get(key);
        if (!p) {
            return;
        }
        const { elapsed, seek } = (0, progress_1.progressValues)(p, now);
        await this.setValue(`${key}.media.elapsed`, elapsed);
        if (this.seekable.has(key)) {
            await this.setValue(`${key}.command.seek`, seek);
        }
    }
    /** Starts or stops the timer that counts the playback position on while something is playing. */
    updateProgressTimer() {
        const running = [...this.progress.values()].some(p => p.running);
        if (running && !this.progressTimer && !this.stopping) {
            this.progressTimer = this.setInterval(() => {
                const now = Date.now();
                for (const [key, p] of this.progress) {
                    if (p.running) {
                        void this.writeProgress(key, now);
                    }
                }
            }, PROGRESS_INTERVAL_MS);
        }
        else if (!running && this.progressTimer) {
            this.clearInterval(this.progressTimer);
            this.progressTimer = null;
        }
    }
    /**
     * Converts a plain-text API key stored by older versions into an encrypted value.
     *
     * @returns true if the instance object was rewritten (the instance is restarted then)
     */
    async migratePlainApiKey() {
        // Since `apikey` is listed in encryptedNative, js-controller decrypts it on start.
        // Values without the `$/aes-192-cbc:` prefix are treated as legacy (XOR) encrypted, so a key that
        // versions <= 1.3.0 stored in plain text arrives as garbage in this.config. Emby/Jellyfin API keys
        // are 32 hex characters; a raw value of exactly that form is plain text and gets encrypted once.
        // Anything else (aes or real legacy encryption) is left alone and this.config is trusted.
        const obj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
        const raw = obj?.native ? obj.native.apikey : '';
        if (typeof raw !== 'string' || !/^[0-9a-f]{32}$/i.test(raw)) {
            return false;
        }
        this.log.info('Encrypting API key stored in plain text by an older version.');
        this.apiKey = raw;
        // updateConfig() encrypts all encryptedNative attributes itself
        await this.updateConfig({ apikey: raw });
        return true;
    }
    /** Starts the periodic REST poll of the sessions and the device cleanup. */
    startPolling() {
        // undefined for instances created by older versions: use the defaults from io-package
        const seconds = this.config.pollInterval === undefined ? 60 : Number(this.config.pollInterval) || 0;
        if (seconds <= 0 || !this.apiKey) {
            return;
        }
        // Emby pushes "Sessions" only on changes (start, stop, pause). The poll keeps
        // info.lastActivity current, catches missed pushes and drives the optional device cleanup.
        this.pollTimer = this.setInterval(() => {
            if (this.connection && this.connection.readyState === WebSocket.OPEN) {
                void this.refreshSessions(true);
            }
        }, Math.max(MIN_POLL_SECONDS, seconds) * 1000);
    }
    /**
     * Device id the adapter uses towards the server. Stable per instance so it does not
     * register as a new device on every start and does not collide with other installations.
     */
    ownDeviceId() {
        return `ioBroker-${this.namespace}`;
    }
    /** Opens the WebSocket connection. Reconnects are scheduled from the close handler only. */
    tryConnect() {
        this.retryTimer = null;
        if (this.stopping) {
            return;
        }
        const prefix = this.config.isSSL ? 'wss://' : 'ws://';
        const url = `${prefix}${this.config.ip}?api_key=${encodeURIComponent(this.apiKey)}&deviceId=${encodeURIComponent(this.ownDeviceId())}`;
        this.log.debug(`try to connect to: ${this.config.ip}`);
        let connection;
        try {
            connection = new WebSocket(url);
        }
        catch (e) {
            this.log.warn(`Connection could not be established: ${e.message}`);
            this.scheduleReconnect();
            return;
        }
        this.connection = connection;
        connection.onopen = () => this.onSocketOpen();
        connection.onmessage = event => this.onSocketMessage(event);
        // WHATWG WebSocket: an error is always followed by a close event, reconnect is handled there
        connection.onerror = event => {
            const message = event.message;
            this.log.debug(`WebSocket error: ${message || 'unknown'}`);
        };
        connection.onclose = event => this.onSocketClose(event);
    }
    /** Schedules exactly one reconnect attempt. */
    scheduleReconnect() {
        if (this.stopping || this.retryTimer) {
            return;
        }
        this.retryTimer = this.setTimeout(() => this.tryConnect(), this.reconnectDelay());
    }
    /** Delay before the next connection attempt: 5 s after a lost connection, then doubled up to 60 s. */
    reconnectDelay() {
        return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.max(0, this.reconnectAttempts - 1));
    }
    /** Connection established: subscribe to session updates and start keepalive. */
    onSocketOpen() {
        this.log.info(`connected with emby (${this.config.ip})`);
        this.reconnectAttempts = 0;
        void this.setState('info.connection', true, true);
        // Emby 4.10 pushes "Sessions" only when something changes (the interval in the
        // data is ignored) and does not answer KeepAlive. A "no data" watchdog would therefore reconnect
        // on every quiet server. The periodic KeepAlive keeps traffic on the socket, so a dead TCP
        // connection ends in a close event and the normal reconnect.
        this.connection?.send(JSON.stringify({ MessageType: 'SessionsStart', Data: '0,10000' }));
        this.startKeepAlive(DEFAULT_KEEPALIVE_MS);
        // the server sends the first "Sessions" message only after the next change, so read the
        // current state right away (also brings states up to date after a reconnect)
        void this.refreshSessions();
        void this.refreshServerInfo();
        void this.refreshPlaylists();
        if (!this.serverInfoTimer && this.apiKey) {
            this.serverInfoTimer = this.setInterval(() => {
                void this.refreshServerInfo();
                void this.refreshPlaylists();
            }, SERVER_INFO_INTERVAL_MS);
        }
    }
    /**
     * Socket closed (server restart, network loss, idle timeout).
     *
     * @param event close event
     */
    onSocketClose(event) {
        if (this.keepAliveTimer) {
            this.clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
        this.connection = null;
        if (this.stopping) {
            return;
        }
        void this.setState('info.connection', false, true);
        this.reconnectAttempts++;
        // only the first failure of an outage is a warning, the following attempts are logged on debug level
        const message = `Connection to emby closed (code ${event?.code}${event?.reason ? `, ${event.reason}` : ''}). Reconnect in ${this.reconnectDelay() / 1000}s`;
        if (this.reconnectAttempts === 1) {
            this.log.warn(message);
        }
        else {
            this.log.debug(message);
        }
        this.scheduleReconnect();
    }
    /**
     * Sends KeepAlive messages in the given interval.
     *
     * @param intervalMs interval in milliseconds
     */
    startKeepAlive(intervalMs) {
        if (this.keepAliveTimer) {
            this.clearInterval(this.keepAliveTimer);
        }
        this.keepAliveTimer = this.setInterval(() => {
            if (this.connection && this.connection.readyState === WebSocket.OPEN) {
                this.connection.send(JSON.stringify({ MessageType: 'KeepAlive' }));
            }
        }, intervalMs);
    }
    /**
     * Dispatches incoming WebSocket messages by MessageType.
     *
     * @param e message event
     */
    onSocketMessage(e) {
        let msg;
        try {
            msg = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data));
        }
        catch {
            this.log.debug(`Ignoring non-JSON message: ${String(e.data).substring(0, 200)}`);
            return;
        }
        this.log.silly(JSON.stringify(msg));
        switch (msg?.MessageType) {
            case 'Sessions':
                this.queueSessions(msg.Data);
                break;
            case 'ForceKeepAlive': {
                // Data = timeout in seconds after which the server drops the connection; answer at half of it
                const seconds = Number(msg.Data);
                if (Number.isFinite(seconds) && seconds > 0) {
                    this.startKeepAlive(Math.max(5_000, (seconds * 1000) / 2));
                }
                if (this.connection && this.connection.readyState === WebSocket.OPEN) {
                    this.connection.send(JSON.stringify({ MessageType: 'KeepAlive' }));
                }
                break;
            }
            case 'KeepAlive':
                break;
            case 'ServerRestarting':
            case 'ServerShuttingDown':
                this.log.info(`Server message: ${msg.MessageType}`);
                break;
            default:
                this.log.debug(`Unhandled message type: ${msg?.MessageType}`);
                break;
        }
    }
    /**
     * Returns true if a session should be skipped according to the ignore list (comma separated
     * session ids or device ids, exact match).
     *
     * @param d session from the server
     */
    isIgnored(d) {
        const list = String(this.config.deviceIds || '')
            .split(/[\s,;]+/)
            .map(s => s.trim())
            .filter(Boolean);
        return (list.includes(d.Id) ||
            (!!d.DeviceId && list.includes(d.DeviceId)) ||
            list.includes(this.deviceKey(d.DeviceId, d.Id)));
    }
    /** Reads version, update and restart information of the server (needs the API key). */
    async refreshServerInfo() {
        if (!this.apiKey) {
            return;
        }
        try {
            const res = await this.apiRequest('GET', 'System/Info');
            const info = (await res.json());
            await this.setValue('server.name', info.ServerName || '');
            await this.setValue('server.version', info.Version || '');
            await this.setValue('server.updateAvailable', info.HasUpdateAvailable === true);
            await this.setValue('server.restartPending', info.HasPendingRestart === true);
        }
        catch (e) {
            this.log.debug(`Could not read server info: ${e.message}`);
        }
    }
    /**
     * Handles sendTo commands.
     *
     * `sendTo('emby.0', 'message', { text, header?, timeoutMs?, device? })` shows a message on one client
     * (device key, session id, device id or device name) or, without `device`, on all connected clients
     * that can display messages.
     *
     * @param obj message from sendTo
     */
    onMessage(obj) {
        if (!obj || typeof obj !== 'object' || !obj.command) {
            return;
        }
        const reply = (result) => {
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, result, obj.callback);
            }
        };
        if (obj.command !== 'message' && obj.command !== 'send') {
            reply({ error: `Unknown command ${obj.command}` });
            return;
        }
        this.sendMessageToClients(obj.message)
            .then(sent => reply(sent.length ? { result: 'ok', sent } : { error: 'No matching client connected' }))
            .catch(e => reply({ error: e.message }));
    }
    /**
     * Shows a message on the matching connected clients.
     *
     * @param payload message text or object with text, header, timeoutMs and device
     * @returns device keys the message was sent to
     */
    async sendMessageToClients(payload) {
        const p = typeof payload === 'string' ? { text: payload } : payload || {};
        const text = p.text === undefined || p.text === null ? '' : String(p.text);
        if (!text) {
            throw new Error('Parameter "text" is missing');
        }
        if (!this.apiKey) {
            throw new Error('No API key configured');
        }
        const timeoutMs = Number(p.timeoutMs);
        const body = { Header: p.header ? String(p.header) : 'ioBroker', Text: text };
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            body.TimeoutMs = Math.round(timeoutMs);
        }
        const wanted = p.device === undefined || p.device === null ? '' : String(p.device);
        const sent = [];
        for (const [key, sessionId] of this.sessionOf) {
            const commands = await this.getStateAsync(`${key}.info.supportedCommands`);
            if (!String(commands?.val || '').includes('DisplayMessage')) {
                continue;
            }
            if (wanted) {
                const name = await this.getStateAsync(`${key}.info.deviceName`);
                const deviceId = await this.getStateAsync(`${key}.info.deviceId`);
                if (![key, sessionId, String(deviceId?.val || ''), String(name?.val || '')].includes(wanted)) {
                    continue;
                }
            }
            await this.apiPost(`Sessions/${encodeURIComponent(sessionId)}/Message`, body);
            sent.push(key);
        }
        return sent;
    }
    /**
     * Whether a session is a connection of this adapter (this or another instance) and not a client.
     *
     * @param deviceId Emby device id of the session
     */
    isIoBrokerConnection(deviceId) {
        // 00001 = fixed id used by versions <= 1.3.0, ioBroker-emby.N = id of every instance since 2.0.0
        return deviceId === '00001' || (!!deviceId && deviceId.startsWith(`ioBroker-${this.name}.`));
    }
    /**
     * Removes the objects that versions <= 2.x created for an ioBroker connection, once per session.
     *
     * @param sessionId session id of the ioBroker connection
     */
    async removeIoBrokerDevice(sessionId) {
        if (this.checkedOwnSessions.has(sessionId)) {
            return;
        }
        this.checkedOwnSessions.add(sessionId);
        const sid = sessionId.replace(this.FORBIDDEN_CHARS, '_');
        const obj = await this.getObjectAsync(sid);
        // only objects without stored device id, so a client with this session id is never touched
        if (obj?.type === 'device' && !obj.native?.deviceId) {
            this.log.info(`Removed objects ${sid} that an older version created for an ioBroker connection`);
            await this.deleteDeviceObjects(sid);
        }
    }
    /**
     * Object id of a client. Derived from the Emby device id, which stays the same across reconnects,
     * unlike the session id.
     *
     * @param deviceId Emby device id
     * @param sessionId session id, used only if the server reports no device id
     */
    deviceKey(deviceId, sessionId) {
        // Emby device ids are hex strings, UUIDs or (web clients) long base64 strings of the
        // user agent. Short ids with safe characters are used as they are, all others are hashed, so the
        // object id is always short, stable and free of forbidden characters.
        if (!deviceId) {
            return sessionId.replace(this.FORBIDDEN_CHARS, '_');
        }
        if (PLAIN_DEVICE_ID.test(deviceId) && !RESERVED_IDS.has(deviceId)) {
            return deviceId;
        }
        return (0, node_crypto_1.createHash)('sha1').update(deviceId).digest('hex').substring(0, 16);
    }
    /**
     * Writes a state only if its value changed.
     *
     * @param id state id below the namespace
     * @param val value
     */
    async setValue(id, val) {
        await this.setStateChangedAsync(id, { val, ack: true });
    }
    /**
     * Processes a Sessions message: updates all reported sessions and marks sessions that are no
     * longer reported as offline.
     *
     * @param list sessions
     */
    async handleSessions(list) {
        if (!this.initialSessionsLoaded) {
            // devices left over from before an adapter restart are marked offline on the first message
            for (const { sid } of await this.getSessionDevices()) {
                this.activeDevices.add(sid);
            }
            this.initialSessionsLoaded = true;
        }
        // one entry per client; a client can have several sessions (e.g. two browser tabs)
        const byKey = new Map();
        for (const d of list) {
            if (!d || typeof d.Id !== 'string' || d.Id === '') {
                continue;
            }
            if (this.isIoBrokerConnection(d.DeviceId)) {
                await this.removeIoBrokerDevice(d.Id);
                continue;
            }
            if (this.isIgnored(d)) {
                this.log.debug(`Device skipped: ${d.DeviceName}`);
                continue;
            }
            const key = this.deviceKey(d.DeviceId, d.Id);
            const other = byKey.get(key);
            if (!other || this.preferSession(d, other)) {
                byKey.set(key, d);
            }
        }
        for (const [key, d] of byKey) {
            if (key !== d.Id && !this.createdDevices.has(key) && (await this.getObjectAsync(d.Id))) {
                // objects of versions <= 2.x use the session id
                await this.migrateDevice(d.Id, key);
            }
            this.sessionOf.set(key, d.Id);
            if (d.UserId) {
                this.userOf.set(key, d.UserId);
            }
            else {
                this.userOf.delete(key);
            }
            // A web client reports SupportsRemoteControl=false while its page is in the
            // background or reconnecting, so the objects are rebuilt whenever this signature changes.
            const signature = JSON.stringify([d.DeviceName, !!d.SupportsRemoteControl, d.SupportedCommands || []]);
            if (this.createdDevices.get(key) !== signature) {
                await this.createDeviceObjects(key, d);
                this.createdDevices.set(key, signature);
            }
            await this.updateSession(key, d);
        }
        for (const key of this.activeDevices) {
            if (!byKey.has(key)) {
                this.sessionOf.delete(key);
                this.userOf.delete(key);
                await this.markDeviceOffline(key);
            }
        }
        this.activeDevices = new Set(byKey.keys());
        const playing = [...byKey.values()].filter(d => d.NowPlayingItem && d.PlayState?.IsPaused !== true).length;
        await this.setValue('server.activeDevices', byKey.size);
        await this.setValue('server.playingDevices', playing);
        this.updateProgressTimer();
    }
    /**
     * Chooses between two sessions of the same client: playing before idle, remote control before
     * none, then the most recent activity.
     *
     * @param a candidate
     * @param b session chosen so far
     * @returns true if a is the better choice
     */
    preferSession(a, b) {
        if (!!a.NowPlayingItem !== !!b.NowPlayingItem) {
            return !!a.NowPlayingItem;
        }
        if (!!a.SupportsRemoteControl !== !!b.SupportsRemoteControl) {
            return !!a.SupportsRemoteControl;
        }
        return (Date.parse(a.LastActivityDate || '') || 0) > (Date.parse(b.LastActivityDate || '') || 0);
    }
    /**
     * Updates the states of one client.
     *
     * @param sid object id of the client (device key)
     * @param d session from the server
     */
    async updateSession(sid, d) {
        await this.setValue(`${sid}.info.online`, true);
        await this.setValue(`${sid}.info.sessionId`, d.Id);
        await this.setValue(`${sid}.info.deviceId`, d.DeviceId || '');
        await this.setValue(`${sid}.info.deviceName`, d.DeviceName || '');
        await this.setValue(`${sid}.info.userName`, d.UserName || '');
        if (Array.isArray(d.SupportedCommands)) {
            await this.setValue(`${sid}.info.supportedCommands`, JSON.stringify(d.SupportedCommands));
        }
        const lastActivity = Date.parse(d.LastActivityDate);
        if (Number.isFinite(lastActivity)) {
            await this.setValue(`${sid}.info.lastActivity`, lastActivity);
        }
        const npi = d.NowPlayingItem;
        const ps = d.PlayState || {};
        const supported = d.SupportsRemoteControl && Array.isArray(d.SupportedCommands) ? d.SupportedCommands : [];
        if (supported.includes('SetRepeatMode')) {
            await this.setValue(`${sid}.media.repeat`, (0, play_1.repeatValue)(ps.RepeatMode));
        }
        if (supported.includes('SetShuffle') && typeof ps.Shuffle === 'boolean') {
            await this.setValue(`${sid}.media.shuffle`, ps.Shuffle);
        }
        if (!npi) {
            this.durationOf.delete(sid);
            this.progress.delete(sid);
            await this.clearMedia(sid);
            this.changeState(sid, 'idle');
            return;
        }
        const str = (v) => (v === undefined || v === null ? '' : String(v));
        const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const list = (v) => (Array.isArray(v) ? v.join(',') : '');
        if (!(typeof npi.RunTimeTicks === 'number' && npi.RunTimeTicks > 0)) {
            // without a duration there is no end time; otherwise it is written with the position below
            await this.setValue(`${sid}.media.endtime`, '');
        }
        await this.setValue(`${sid}.media.title`, str(npi.Name));
        await this.setValue(`${sid}.media.description`, str(npi.Overview));
        await this.setValue(`${sid}.media.type`, str(npi.Type));
        await this.setValue(`${sid}.media.rating`, num(npi.CommunityRating));
        await this.setValue(`${sid}.media.year`, num(npi.ProductionYear));
        await this.setValue(`${sid}.media.tags`, list(npi.Taglines));
        await this.setValue(`${sid}.media.genres`, list(npi.Genres));
        await this.setValue(`${sid}.media.backdropimage`, list(npi.BackdropImageTags));
        await this.setValue(`${sid}.media.ratio`, num(npi.PrimaryImageAspectRatio));
        await this.setValue(`${sid}.media.agerating`, str(npi.OfficialRating));
        await this.setValue(`${sid}.media.originaltitle`, str(npi.OriginalTitle));
        await this.setValue(`${sid}.media.seasonName`, str(npi.SeasonName));
        await this.setValue(`${sid}.media.seriesName`, npi.SeasonName !== undefined ? str(npi.SeriesName) : '');
        await this.setValue(`${sid}.media.itemId`, str(npi.Id));
        await this.setValue(`${sid}.media.album`, str(npi.Album));
        await this.setValue(`${sid}.media.artist`, Array.isArray(npi.Artists) && npi.Artists.length ? npi.Artists.join(', ') : str(npi.AlbumArtist));
        await this.setValue(`${sid}.media.episode`, npi.Type === 'Episode' ? num(npi.IndexNumber) : null);
        await this.setValue(`${sid}.media.isMuted`, ps.IsMuted === true);
        if (typeof ps.VolumeLevel === 'number' &&
            d.SupportsRemoteControl &&
            Array.isArray(d.SupportedCommands) &&
            d.SupportedCommands.includes('SetVolume')) {
            await this.setValue(`${sid}.command.volume`, ps.VolumeLevel);
        }
        const duration = typeof npi.RunTimeTicks === 'number' && npi.RunTimeTicks > 0 ? npi.RunTimeTicks : 0;
        this.durationOf.set(sid, duration);
        await this.setValue(`${sid}.media.duration`, duration ? Math.round(duration / progress_1.TICKS_PER_SECOND) : null);
        if (d.SupportsRemoteControl) {
            this.seekable.add(sid);
        }
        else {
            this.seekable.delete(sid);
        }
        // Some clients never report a position (e.g. the web client while it transcodes music); the position is
        // then counted from the start of the item.
        const now = Date.now();
        const progress = (0, progress_1.updateProgress)(this.progress.get(sid), d, now);
        if (progress) {
            this.progress.set(sid, progress);
            await this.writeProgress(sid, now);
            if (progress.durationSec > 0) {
                await this.setValue(`${sid}.media.endtime`, formatEndTime((progress.durationSec - Math.min((0, progress_1.progressValues)(progress, now).elapsed, progress.durationSec)) *
                    1000));
            }
        }
        const basePoster = `${this.baseUrl()}/Items/`;
        let posters = ['', '', ''];
        if (npi.Type === 'Episode') {
            posters = [
                `${basePoster}${npi.SeriesId}/Images/Primary`,
                `${basePoster}${npi.SeasonId}/Images/Primary`,
                `${basePoster}${npi.Id}/Images/Primary`,
            ];
        }
        else if (npi.Type === 'Movie') {
            posters = [`${basePoster}${npi.Id}/Images/Primary`, '', ''];
        }
        await this.setValue(`${sid}.posters.main`, posters[0]);
        await this.setValue(`${sid}.posters.season`, posters[1]);
        await this.setValue(`${sid}.posters.episode`, posters[2]);
        // not every client reports MediaSourceId (the web client while it transcodes music does not)
        if (!ps.IsPaused) {
            this.changeState(sid, 'playing');
        }
        else {
            this.changeState(sid, 'paused');
        }
    }
    /**
     * Resets all media states of a session.
     *
     * @param sid session id
     */
    async clearMedia(sid) {
        for (const s of [
            'title',
            'description',
            'seasonName',
            'seriesName',
            'endtime',
            'tags',
            'genres',
            'backdropimage',
            'agerating',
            'originaltitle',
        ]) {
            await this.setValue(`${sid}.media.${s}`, '');
        }
        for (const s of ['rating', 'year', 'ratio']) {
            await this.setValue(`${sid}.media.${s}`, null);
        }
        // clients last seen by an older version (marked offline at start) do not have these states yet
        if (await this.getObjectAsync(`${sid}.media.itemId`)) {
            for (const s of ['itemId', 'album', 'artist']) {
                await this.setValue(`${sid}.media.${s}`, '');
            }
            await this.setValue(`${sid}.media.episode`, null);
        }
        // clients last seen by an older version (marked offline at start) have no elapsed/duration yet
        if (await this.getObjectAsync(`${sid}.media.elapsed`)) {
            await this.setValue(`${sid}.media.elapsed`, null);
            await this.setValue(`${sid}.media.duration`, null);
        }
        // only clients with remote control have command.seek
        if (await this.getObjectAsync(`${sid}.command.seek`)) {
            await this.setValue(`${sid}.command.seek`, null);
        }
        await this.setValue(`${sid}.media.type`, 'None');
        await this.setValue(`${sid}.media.isMuted`, false);
        for (const s of ['main', 'season', 'episode']) {
            await this.setValue(`${sid}.posters.${s}`, '');
        }
    }
    /**
     * Moves the objects of version 2.x (device object stored the device id in native.deviceId, but the
     * object id was the session id) to the device key, once on start.
     */
    async migrateStoredDevices() {
        for (const { sid, obj } of await this.getSessionDevices()) {
            const deviceId = obj?.native?.deviceId || '';
            if (!deviceId) {
                // versions <= 1.3.0: migrated as soon as the server reports the session again
                continue;
            }
            const key = this.deviceKey(deviceId, sid);
            if (key === sid) {
                continue;
            }
            if (await this.getObjectAsync(key)) {
                // an older session of a client that was already migrated
                this.log.info(`Removing objects of old session ${sid} of client "${nameOf(obj.common.name)}"`);
                await this.delObjectAsync(sid, { recursive: true });
                continue;
            }
            await this.migrateDevice(sid, key);
        }
    }
    /**
     * Sets the roles of ROLE_UPDATES on the objects of all clients, also of clients that are not connected and
     * therefore not recreated by createDeviceObjects(). Only objects with a different role are written.
     */
    async updateStoredRoles() {
        const objects = await this.getAdapterObjectsAsync();
        const depth = this.namespace.split('.').length + 3;
        let count = 0;
        for (const [id, obj] of Object.entries(objects)) {
            const parts = id.split('.');
            if (obj?.type !== 'state' || parts.length !== depth) {
                continue;
            }
            const role = ROLE_UPDATES[parts.slice(-2).join('.')];
            if (role && obj.common?.role !== role) {
                // objects of versions <= 1.3.0 also have an invalid type, the js-controller warns on every write
                const type = validType(obj.common?.type, role);
                await this.extendForeignObjectAsync(id, { common: { role, type } });
                count++;
            }
        }
        if (count) {
            this.log.info(`Updated the role of ${count} states to the official ioBroker state roles`);
        }
    }
    /**
     * Moves all objects and states of a client to a new object id: objects including common.custom
     * (history settings), current values and the membership in rooms and functions. The old objects are
     * deleted afterwards.
     *
     * @param oldId old object id (session id)
     * @param newId new object id (device key)
     */
    async migrateDevice(oldId, newId) {
        const oldPrefix = `${this.namespace}.${oldId}`;
        const newPrefix = `${this.namespace}.${newId}`;
        const objects = await this.getForeignObjectsAsync(`${oldPrefix}.*`);
        const device = await this.getForeignObjectAsync(oldPrefix);
        if (device) {
            objects[oldPrefix] = device;
        }
        const ids = Object.keys(objects)
            .filter(id => id === oldPrefix || id.startsWith(`${oldPrefix}.`))
            .sort((a, b) => a.length - b.length);
        if (!ids.length) {
            return;
        }
        // IoBroker has no rename. Objects are copied with common.custom, so history adapters
        // continue on the new id; the data already recorded stays under the old id in the database.
        for (const id of ids) {
            const obj = objects[id];
            const target = newPrefix + id.substring(oldPrefix.length);
            const common = { ...obj.common };
            if (obj.type === 'state' && !STATE_TYPES.has(String(common.type))) {
                // corrected by createDeviceObjects afterwards, set here to avoid warnings of the js-controller
                common.type = validType(common.type, common.role);
            }
            await this.setForeignObjectAsync(target, {
                type: obj.type,
                common,
                native: obj.native || {},
            });
            if (obj.type === 'state') {
                const st = await this.getForeignStateAsync(id);
                if (st) {
                    await this.setForeignStateAsync(target, { val: st.val, ack: true, ts: st.ts, q: st.q });
                }
            }
        }
        const enums = await this.getForeignObjectsAsync('enum.*', 'enum');
        for (const [enumId, enumObj] of Object.entries(enums)) {
            const members = Array.isArray(enumObj?.common?.members) ? enumObj.common.members : [];
            if (!members.some(m => ids.includes(m))) {
                continue;
            }
            const updated = members.map(m => (ids.includes(m) ? newPrefix + m.substring(oldPrefix.length) : m));
            await this.extendForeignObjectAsync(enumId, { common: { members: updated } });
        }
        this.log.info(`Migrated objects of "${nameOf(device?.common?.name ?? oldId)}" from ${oldId} to ${newId}. Scripts and visualisations using the old id have to be adjusted.`);
        await this.deleteDeviceObjects(oldId);
    }
    /**
     * Deletes all objects of a client and forgets its runtime state.
     *
     * @param sid object id of the client
     */
    async deleteDeviceObjects(sid) {
        this.activeDevices.delete(sid);
        this.createdDevices.delete(sid);
        this.sessionOf.delete(sid);
        if (this.timeoutplays[sid]) {
            this.clearTimeout(this.timeoutplays[sid]);
        }
        delete this.timeoutplays[sid];
        delete this.timeoutstates[sid];
        delete this.timeoutstarted[sid];
        delete this.laststates[sid];
        this.durationOf.delete(sid);
        await this.delObjectAsync(sid, { recursive: true });
    }
    /**
     * Marks a client the server no longer reports (client closed, TV switched off).
     *
     * @param sid object id of the client
     */
    async markDeviceOffline(sid) {
        if (!(await this.getObjectAsync(sid))) {
            // objects were deleted in the meantime, nothing to update
            return;
        }
        this.log.debug(`Client ${sid} is no longer active`);
        // objects created by versions <= 1.3.0 have no info.online yet
        await this.extendObjectAsync(`${sid}.info.online`, roState('Connected to the server', 'boolean', 'indicator.reachable'));
        await this.setValue(`${sid}.info.online`, false);
        this.progress.delete(sid);
        this.durationOf.delete(sid);
        await this.clearMedia(sid);
        this.changeState(sid, 'idle');
    }
    /**
     * Sets media.state; changes away from "playing" are delayed by the configured timeout
     * to suppress short flickering.
     *
     * @param id session id
     * @param state idle | paused | playing
     */
    changeState(id, state) {
        if (this.laststates[id] === state) {
            return;
        }
        if (state === 'playing') {
            if (this.timeoutplays[id]) {
                this.clearTimeout(this.timeoutplays[id]);
                this.timeoutplays[id] = null;
            }
            this.timeoutstarted[id] = false;
            void this.setState(`${id}.media.state`, state, true);
        }
        else {
            this.timeoutstates[id] = state;
            if (!this.timeoutstarted[id]) {
                this.timeoutstarted[id] = true;
                this.timeoutplays[id] = this.setTimeout(() => {
                    this.timeoutplays[id] = null;
                    this.timeoutstarted[id] = false;
                    void this.setState(`${id}.media.state`, this.timeoutstates[id], true);
                }, Number(this.config.timeout) || 0);
            }
        }
        this.laststates[id] = state;
    }
    /**
     * Creates or updates the objects of a client. Uses extendObject so objects created by older
     * versions with invalid types (e.g. common.type "button") are corrected.
     *
     * @param sid object id of the client (device key)
     * @param device session from the server
     */
    async createDeviceObjects(sid, device) {
        await this.setObjectNotExistsAsync(sid, {
            type: 'device',
            common: { name: device.DeviceName || sid },
            native: {},
        });
        // the display name can be changed in the Emby dashboard (Devices), keep it in sync
        await this.extendObjectAsync(sid, {
            common: { name: device.DeviceName || sid },
            native: { deviceId: device.DeviceId || '' },
        });
        const objs = {
            info: { type: 'channel', common: { name: (0, names_1.tr)('Information') }, native: {} },
            media: { type: 'channel', common: { name: (0, names_1.tr)('Now playing') }, native: {} },
            posters: { type: 'channel', common: { name: (0, names_1.tr)('Posters') }, native: {} },
            'info.online': roState('Connected to the server', 'boolean', 'indicator.reachable'),
            'info.deviceId': roState('Emby device id', 'string', 'text'),
            'info.sessionId': roState('Current Emby session id', 'string', 'text'),
            'info.deviceName': roState('Device name', 'string', 'info.name'),
            'info.userName': roState('User', 'string', 'info.name'),
            'info.supportedCommands': roState('Supported commands', 'string', 'json'),
            'info.lastActivity': roState('Last activity', 'number', 'date'),
            'media.state': {
                type: 'state',
                common: {
                    name: (0, names_1.tr)('Playback state'),
                    role: 'media.state',
                    type: 'string',
                    read: true,
                    write: false,
                    states: { idle: 'Idle', paused: 'Paused', playing: 'Playing' },
                },
                native: {},
            },
            'media.isMuted': roState('Muted', 'boolean', 'media.mute'),
            'media.title': roState('Title', 'string', 'media.title'),
            'media.seriesName': roState('Series', 'string', 'media.title'),
            'media.seasonName': roState('Season', 'string', 'media.season'),
            'media.type': roState('Type', 'string', 'text'),
            'media.description': roState('Description', 'string', 'text'),
            'media.endtime': roState('Expected end', 'string', 'text'),
            'media.rating': roState('Community rating', 'number', 'value'),
            'media.year': roState('Production year', 'number', 'media.date'),
            'media.tags': roState('Taglines', 'string', 'text'),
            'media.genres': roState('Genres', 'string', 'media.genre'),
            'media.backdropimage': roState('Backdrop image tags', 'string', 'text'),
            'media.ratio': roState('Aspect ratio', 'number', 'value'),
            'media.agerating': roState('Age rating', 'string', 'text'),
            'media.originaltitle': roState('Original title', 'string', 'text'),
            'media.itemId': roState('Emby id of the item', 'string', 'text'),
            'media.album': roState('Album', 'string', 'media.album'),
            'media.artist': roState('Artist', 'string', 'media.artist'),
            'media.episode': roState('Episode number', 'number', 'media.episode'),
            'media.elapsed': {
                type: 'state',
                common: {
                    name: (0, names_1.tr)('Elapsed time'),
                    role: 'media.elapsed',
                    type: 'number',
                    unit: 's',
                    read: true,
                    write: false,
                },
                native: {},
            },
            'media.duration': {
                type: 'state',
                common: {
                    name: (0, names_1.tr)('Duration'),
                    role: 'media.duration',
                    type: 'number',
                    unit: 's',
                    read: true,
                    write: false,
                },
                native: {},
            },
            'posters.main': roState('Main poster', 'string', 'media.cover'),
            'posters.episode': roState('Episode image', 'string', 'text.url'),
            'posters.season': roState('Season poster', 'string', 'text.url'),
        };
        if (device.SupportsRemoteControl) {
            objs.command = { type: 'channel', common: { name: (0, names_1.tr)('Remote control') }, native: {} };
            objs['command.pause'] = button('Pause', 'button.pause');
            objs['command.play'] = button('Play', 'button.play');
            objs['command.toggleplay'] = button('Play/pause');
            objs['command.stop'] = button('Stop', 'button.stop');
            objs['command.next'] = button('Next', 'button.next');
            objs['command.previous'] = button('Previous', 'button.prev');
            objs['command.forward'] = button('Skip forward', 'button.forward');
            objs['command.rewind'] = button('Skip back', 'button.reverse');
            const playText = (name) => ({
                type: 'state',
                common: { name: (0, names_1.tr)(name), role: 'text', type: 'string', read: false, write: true },
                native: {},
            });
            objs['command.playTitle'] = playText('Play title (name or id)');
            objs['command.playPlaylist'] = playText('Play playlist (name or id)');
            objs['command.playAlbum'] = playText('Play album (name or id)');
            objs['command.playArtist'] = playText('Play artist (name or id)');
            objs['command.playShuffled'] = playText('Play shuffled (name or id)');
            objs['command.seek'] = {
                type: 'state',
                common: {
                    name: (0, names_1.tr)('Position (write to jump)'),
                    role: 'media.seek',
                    type: 'number',
                    unit: '%',
                    min: 0,
                    max: 100,
                    read: true,
                    write: true,
                },
                native: {},
            };
            objs['command.generalCommand'] = {
                type: 'state',
                common: {
                    name: (0, names_1.tr)('General command (JSON)'),
                    role: 'json',
                    type: 'string',
                    read: false,
                    write: true,
                },
                native: {},
            };
            const supported = Array.isArray(device.SupportedCommands) ? device.SupportedCommands : [];
            for (const c of supported) {
                switch (c) {
                    case 'DisplayMessage':
                        objs['command.message'] = {
                            type: 'state',
                            common: {
                                name: (0, names_1.tr)('Short message'),
                                role: 'text',
                                type: 'string',
                                read: false,
                                write: true,
                            },
                            native: {},
                        };
                        objs['command.dialog'] = {
                            type: 'state',
                            common: {
                                name: (0, names_1.tr)('Dialog message'),
                                role: 'text',
                                type: 'string',
                                read: false,
                                write: true,
                            },
                            native: {},
                        };
                        break;
                    case 'GoHome':
                        objs['command.goHome'] = button('Home screen');
                        break;
                    case 'SetVolume':
                        objs['command.volume'] = {
                            type: 'state',
                            common: {
                                name: (0, names_1.tr)('Volume'),
                                role: 'level.volume',
                                type: 'number',
                                min: 0,
                                max: 100,
                                read: true,
                                write: true,
                            },
                            native: {},
                        };
                        break;
                    case 'GoToSearch':
                        objs['command.goToSearch'] = button('Open search');
                        break;
                    case 'Back':
                        objs['command.back'] = button('Back');
                        break;
                    case 'Mute':
                        objs['command.mute'] = button('Mute');
                        break;
                    case 'Unmute':
                    case 'UnMute':
                        objs['command.unmute'] = button('Unmute');
                        break;
                    case 'ToggleMute':
                        objs['command.togglemute'] = button('Mute on/off');
                        break;
                    case 'VolumeUp':
                        objs['command.volumeUp'] = button('Volume up', 'button.volume.up');
                        break;
                    case 'VolumeDown':
                        objs['command.volumeDown'] = button('Volume down', 'button.volume.down');
                        break;
                    case 'SetRepeatMode':
                        objs['media.repeat'] = {
                            type: 'state',
                            common: {
                                name: (0, names_1.tr)('Repeat'),
                                role: 'media.mode.repeat',
                                type: 'number',
                                read: true,
                                write: true,
                                states: { 0: 'off', 1: 'all', 2: 'one' },
                            },
                            native: {},
                        };
                        break;
                    case 'SetShuffle':
                        objs['media.shuffle'] = {
                            type: 'state',
                            common: {
                                name: (0, names_1.tr)('Shuffle'),
                                role: 'media.mode.shuffle',
                                type: 'boolean',
                                read: true,
                                write: true,
                            },
                            native: {},
                        };
                        break;
                }
            }
        }
        for (const [id, obj] of Object.entries(objs)) {
            await this.extendObjectAsync(`${sid}.${id}`, obj);
        }
        if (device.SupportsRemoteControl) {
            this.seekable.add(sid);
            await this.applyPlaylistStates(sid);
        }
    }
}
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options) => new EmbyAdapter(options);
}
else {
    // otherwise start the instance directly
    (() => new EmbyAdapter())();
}
//# sourceMappingURL=main.js.map