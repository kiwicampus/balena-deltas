## Balena Sripts

## Before start

Install all the dependencies

```
npm install
```

### Delta Calculation
This script is used to trigger a balena deltas calculation between all devices current releases and the latest release. Usage:

```
node create_deltas.js <Fleet-Name>
```

You can pass a list of fleets as well:

```
node create_deltas.js <Fleet-Name1> <Fleet-Name2> <Fleet-Name3> ...
```

To calculate rollback deltas (delta between latest release and its immediate predecessor):

```
node create_deltas.js --create-rollback-delta <Fleet-Name>
```

Remember to set the following environment variables:
- BALENA_TOKEN: Your balena API token

### Update Release Version
This script is used to update the last release version of a fleet to the next version in the sequence. Usage:

```
node update_release_version.js <Fleet-Name> <Fleet-Name2> <Fleet-Name3> ...
```

To simulate the update without making any changes:

```
node update_release_version.js --dry-run <Fleet-Name> <Fleet-Name2> <Fleet-Name3> ...
```

### Create Delta for device with target branch
There is a convenient script to create a delta for a device with a target branch. This script will look for the device_name in Balena and then find in its fleet the latest pushed release that has the target_branch tag (added by default when pushing to balena with our `push.sh` script). Then it will create a delta between the current release and the target release.

```
node calculate_device_delta.js <device_name> <target_branch>
```

Where `<device_name>` is the name of the device in Balena, for example `kiwibot4F666`; and `<target_branch>` is the branch name you want to use as target for the delta. For example `pre-staging`.

Remember to set the following environment variables:
- BALENA_TOKEN: Your balena API token


