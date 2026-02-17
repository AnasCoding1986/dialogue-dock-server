const dns = require('dns');
const shards = [
    'cluster0-shard-00-00.zdajqzn.mongodb.net',
    'cluster0-shard-00-01.zdajqzn.mongodb.net',
    'cluster0-shard-00-02.zdajqzn.mongodb.net'
];

shards.forEach(shard => {
    dns.lookup(shard, (err, address) => {
        if (err) console.log(`${shard} FAILED: ${err.code}`);
        else console.log(`${shard} RESOLVED: ${address}`);
    });
});
