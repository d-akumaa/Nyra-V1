const dns = require('dns');
const axios = require('axios');

// Shared HTTP client for the unofficial download APIs.
//  - IPv4 only: the host has no IPv6 route (connect ENETUNREACH 2a06:...).
//  - DNS fallback: some hosts fail to resolve api domains (getaddrinfo
//    ENOTFOUND), so when the system resolver fails we ask public DNS.
const resolver = new dns.Resolver();
resolver.setServers(['1.1.1.1', '8.8.8.8']);

function reply(options, callback, addresses) {
    if (options && options.all) return callback(null, addresses.map(address => ({ address, family: 4 })));
    return callback(null, addresses[0], 4);
}

function lookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }

    dns.lookup(hostname, { family: 4, all: true }, (err, results) => {
        if (!err && results && results.length) {
            return reply(options, callback, results.map(r => r.address));
        }
        resolver.resolve4(hostname, (err2, addresses) => {
            if (err2 || !addresses || !addresses.length) return callback(err || err2);
            reply(options, callback, addresses);
        });
    });
}

module.exports = axios.create({ family: 4, lookup });
module.exports.lookup = lookup; // exposed for tests
