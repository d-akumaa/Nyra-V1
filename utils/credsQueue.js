function createSerialQueue() {
    let tail = Promise.resolve();

    function enqueue(fn) {
        const run = tail.then(() => fn());
        tail = run.catch(() => {});
        return run;
    }

    enqueue.drain = () => tail;

    return enqueue;
}

module.exports = { createSerialQueue };
