const dns = require('dns');
try {
    dns.setServers(['8.8.8.8']);
    console.log("Using 8.8.8.8");
} catch (e) { console.error("Could not set DNS", e); }

const shards = [
    'cluster0-shard-00-00.zdajqzn.mongodb.net',
    'cluster0-shard-00-01.zdajqzn.mongodb.net',
    'cluster0-shard-00-02.zdajqzn.mongodb.net'
];

shards.forEach(shard => {
    dns.resolve4(shard, (err, addresses) => {
        if (err) console.log(`${shard} FAILED: ${err.code}`);
        else console.log(`${shard} RESOLVED: ${addresses}`);
    });
});
