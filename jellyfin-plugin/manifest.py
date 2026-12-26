"""Builds the Jellyfin repository manifest: the new version from the zip's meta.json first,
then the versions already in the old manifest. Also writes changelog.txt next to --out."""
import argparse, hashlib, json, os, zipfile

a = argparse.ArgumentParser()
a.add_argument('--zip', required=True)
a.add_argument('--url', required=True)
a.add_argument('--image', default='')
a.add_argument('--old')
a.add_argument('--out', required=True)
args = a.parse_args()

with zipfile.ZipFile(args.zip) as z:
    meta = json.loads(z.read('meta.json'))
with open(args.zip, 'rb') as f:
    md5 = hashlib.md5(f.read()).hexdigest()

versions = []
if args.old and os.path.exists(args.old):
    with open(args.old) as f:
        versions = json.load(f)[0]['versions']
versions = [v for v in versions if v['version'] != meta['version']]
versions.insert(0, {
    'version': meta['version'],
    'changelog': meta['changelog'],
    'targetAbi': meta['targetAbi'],
    'sourceUrl': args.url,
    'checksum': md5,
    'timestamp': meta['timestamp'],
})

manifest = [{
    'guid': meta['guid'],
    'name': meta['name'],
    'description': meta['description'],
    'overview': meta['overview'],
    'owner': meta['owner'],
    'category': meta['category'],
    'imageUrl': args.image,
    'versions': versions,
}]
with open(args.out, 'w') as f:
    json.dump(manifest, f, indent=2)
with open(os.path.join(os.path.dirname(args.out), 'changelog.txt'), 'w') as f:
    f.write(meta['changelog'] + '\n')
print(json.dumps(manifest, indent=2))
