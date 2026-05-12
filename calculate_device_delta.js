const { balena, retryOperation, getFleetIdByName, getRevision } = require('./shared_utils');
const { getUpdateInfo, prepareUpdate } = require('@balena/release-update');

const balenaApiToken = process.env.BALENA_TOKEN;
const deviceName = process.argv[2];
const targetBranch = process.argv[3];

if (!balenaApiToken) {
    console.error('Environment variable BALENA_TOKEN not set');
    process.exit(1);
}

if (!deviceName || !targetBranch) {
    console.error('Usage: node calculate_device_delta.js <device_name> <branch_name>');
    console.error('Example: node calculate_device_delta.js rkiwi123 staging');
    process.exit(1);
}

async function findDeviceAndFleet(deviceName) {
    try {
        console.log(`Searching for device: ${deviceName}`);
        
        // Search for the device by name across all accessible fleets
        const devices = await retryOperation(
            async () => await balena.models.device.getByName(deviceName)
        );
        
        if (!devices || devices.length === 0) {
            throw new Error(`Device "${deviceName}" not found`);
        }
        const device = devices[0];
        console.log(`Found device: ${device.device_name} (ID: ${device.id})`);
        console.log(`Device belongs to fleet ID: ${device.belongs_to__application.__id}`);
        
        // Get fleet information
        const fleet = await retryOperation(
            async () => await balena.models.application.get(device.belongs_to__application.__id)
        );
        
        console.log(`Fleet name: ${fleet.app_name}`);
        
        return { device, fleet };
    } catch (error) {
        throw new Error(`Failed to find device: ${error.message}`);
    }
}

async function getCurrentDeviceRelease(device) {
    try {
        if (!device.is_running__release || !device.is_running__release.__id) {
            throw new Error(`Device "${device.device_name}" is not running any release`);
        }
        
        const currentReleaseId = device.is_running__release.__id;
        console.log(`Device is currently running release ID: ${currentReleaseId}`);
        
        // Get full release information
        const currentRelease = await retryOperation(
            async () => await balena.models.release.get(currentReleaseId)
        );
        
        console.log(`Current release: ${getRevision(currentRelease)} (ID: ${currentRelease.id})`);
        
        return currentRelease;
    } catch (error) {
        throw new Error(`Failed to get current device release: ${error.message}`);
    }
}

async function findLatestReleaseWithBranch(fleetId, targetBranch) {
    try {
        console.log(`Searching for latest release with branch tag: ${targetBranch}`);
        
        // Get all successful releases for the fleet
        const releases = await retryOperation(
            async () => await balena.models.release.getAllByApplication(fleetId, {
                $select: ['id', 'revision', 'semver', 'created_at'],
                $filter: { status: 'success' },
                $orderby: { created_at: 'desc' },
                $expand: {
                    release_tag: {
                        $select: ['tag_key', 'value'],
                        $filter: { tag_key: 'branch' }
                    }
                }
            })
        );
        
        if (!releases || releases.length === 0) {
            throw new Error('No successful releases found in the fleet');
        }
        
        // Find the latest release with the specified branch tag
        const targetRelease = releases.find(release => {
            const branchTags = release.release_tag || [];
            return branchTags.some(tag => tag.tag_key === 'branch' && tag.value === targetBranch);
        });
        
        if (!targetRelease) {
            throw new Error(`No release found with branch tag: ${targetBranch}`);
        }
        
        console.log(`Found target release: ${getRevision(targetRelease)} (ID: ${targetRelease.id})`);
        console.log(`Target release created at: ${targetRelease.created_at}`);
        
        return targetRelease;
    } catch (error) {
        throw new Error(`Failed to find release with branch tag: ${error.message}`);
    }
}

async function calculateDelta(fromRelease, toRelease) {
    try {
        console.log(`\nCalculating delta from ${getRevision(fromRelease)} to ${getRevision(toRelease)}`);
        
        // Check if delta is available
        const updateInfo = await retryOperation(async () => {
            return await getUpdateInfo(fromRelease.id, toRelease.id);
        });
        
        console.log('Update info:', updateInfo);
        
        // Calculate the delta
        const delta = await retryOperation(async () => {
            return await prepareUpdate(fromRelease.id, toRelease.id, { wait: true });
        });
        
        const deltaSizeMB = (delta.estimated_total_payload_size / (1024 * 1024)).toFixed(2);
        
        console.log(`\n=== DELTA CALCULATION RESULT ===`);
        console.log(`From Release: ${getRevision(fromRelease)} (ID: ${fromRelease.id})`);
        console.log(`To Release: ${getRevision(toRelease)} (ID: ${toRelease.id})`);
        console.log(`Delta Size: ${deltaSizeMB} MB`);
        console.log(`Estimated Total Payload Size: ${delta.estimated_total_payload_size} bytes`);
        
        return {
            fromRelease,
            toRelease,
            deltaSizeMB,
            deltaInfo: delta
        };
        
    } catch (error) {
        throw new Error(`Failed to calculate delta: ${error.message}`);
    }
}

async function main() {
    try {
        // Authenticate with Balena API
        await retryOperation(
            async () => await balena.auth.loginWithToken(balenaApiToken)
        );
        console.log('Successfully authenticated with Balena API');
        
        // Step 1: Find the device and its fleet
        const { device, fleet } = await findDeviceAndFleet(deviceName);
        
        // Step 2: Get the current release of the device
        const currentRelease = await getCurrentDeviceRelease(device);
        
        // Step 3: Find the latest release with the specified branch tag
        const targetRelease = await findLatestReleaseWithBranch(fleet.id, targetBranch);
        
        // Step 4: Check if releases are the same
        if (currentRelease.id === targetRelease.id) {
            console.log(`\n=== RESULT ===`);
            console.log(`Device "${deviceName}" is already running the latest release with branch "${targetBranch}"`);
            console.log(`Current release: ${getRevision(currentRelease)}`);
            console.log(`No delta calculation needed - releases are identical`);
            return;
        }
        
        // Step 5: Calculate the delta between releases
        const deltaResult = await calculateDelta(currentRelease, targetRelease);
        
        console.log(`\n=== SUMMARY ===`);
        console.log(`Device: ${deviceName}`);
        console.log(`Fleet: ${fleet.app_name}`);
        console.log(`Current Release: ${getRevision(currentRelease)}`);
        console.log(`Target Release: ${getRevision(targetRelease)} (branch: ${targetBranch})`);
        console.log(`Delta Size: ${deltaResult.deltaSizeMB} MB`);
        
    } catch (error) {
        console.error(`Error: ${error.message}`);
        process.exit(1);
    }
}

// Run the main function
main().catch(error => {
    console.error(`Unexpected error: ${error.message}`);
    process.exit(1);
}); 