'use strict';
// Direct media-intent matching ("nyra make this an mp3" as a reply to a video): node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/stubMissing');

const handler = require('../handlers/commandHandler');
const tools = require('../utils/chatbot/tools');

handler.loadPlugins();
tools.setSource({ get: handler.getCommand, all: handler.getAllCommands });

const cmd = (text, type) => tools.mediaMatch(text, type)?.command ?? null;

test('the phrases that failed in testing now resolve', () => {
    assert.equal(cmd('make this an mp3', 'videoMessage'), 'toaudio');
    assert.equal(cmd('turn this to an image', 'stickerMessage'), 'toimg');
    assert.equal(cmd('remove the background', 'imageMessage'), 'removebg');
});

test('other natural phrasings', () => {
    assert.equal(cmd('can you convert the video to audio please', 'videoMessage'), 'toaudio');
    assert.equal(cmd('make this sticker a gif', 'stickerMessage'), 'togif');
    assert.equal(cmd('turn this into a video', 'stickerMessage'), 'tovid');
    assert.equal(cmd('make this a sticker', 'imageMessage'), 'sticker');
    assert.equal(cmd('cut out the bg pls', 'imageMessage'), 'removebg');
});

test('when two targets are named the last one wins', () => {
    assert.equal(cmd('turn this video into a sticker', 'videoMessage'), 'sticker');
    assert.equal(cmd('turn this sticker into a video', 'stickerMessage'), 'tovid');
});

test('the media type must suit the command', () => {
    assert.equal(cmd('remove the background', 'videoMessage'), null);
    assert.equal(cmd('turn this to an image', 'imageMessage'), null);
    assert.equal(cmd('make this an mp3', 'imageMessage'), null);
});

test('plain chat about media does not trigger anything', () => {
    assert.equal(cmd('nice picture', 'stickerMessage'), null);          // no request cue
    assert.equal(cmd('what a lovely background', 'imageMessage'), null);
    assert.equal(cmd('lol', 'videoMessage'), null);
    assert.equal(cmd('make this an mp3', null), null);                  // no media attached or replied to
    assert.equal(cmd('', 'videoMessage'), null);
});

test('long rambling messages are left to the normal chat path', () => {
    const long = 'honestly i was thinking we could maybe at some point make this an mp3 but only if everyone else agrees about it';
    assert.equal(cmd(long, 'videoMessage'), null);
});

test('only opted-in commands can ever come out of it', () => {
    const real = tools.mediaMatch('make this an mp3', 'videoMessage');
    assert.ok(real && real.tool && real.tool.natural === true);
    tools.setSource({ get: () => null, all: () => new Map() });         // registry without them: nothing resolves
    assert.equal(tools.mediaMatch('make this an mp3', 'videoMessage'), null);
    tools.setSource({ get: handler.getCommand, all: handler.getAllCommands });
});
