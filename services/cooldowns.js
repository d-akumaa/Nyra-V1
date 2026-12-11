const cooldownsMap = new Map();

/**
 * Checks and updates cooldown for a specific user and command/action.
 * @param {string} userId - Sender JID or phone number
 * @param {string} actionName - Command name or action key
 * @param {number} cooldownSeconds - Cooldown duration in seconds
 * @returns {number} 0 if allowed, or remaining seconds if on cooldown
 */
function checkCooldown(userId, actionName, cooldownSeconds) {
    const key = `${userId}_${actionName}`;
    const now = Date.now();
    const expirationTime = cooldownsMap.get(key) || 0;

    if (now < expirationTime) {
        const timeLeft = (expirationTime - now) / 1000;
        return Math.ceil(timeLeft);
    }

    const expireAt = now + (cooldownSeconds * 1000);
    cooldownsMap.set(key, expireAt);
    return 0;
}

/**
 * Clears a specific cooldown manually.
 */
function clearCooldown(userId, actionName) {
    const key = `${userId}_${actionName}`;
    cooldownsMap.delete(key);
}

module.exports = {
    checkCooldown,
    clearCooldown
};
