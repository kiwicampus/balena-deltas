const { balena, retryOperation, getFleetIdByName, getRevision } = require('./shared_utils');
const { getUpdateInfo, prepareUpdate } = require('@balena/release-update');
const fs = require('fs');
const path = require('path');

const balenaApiToken = process.env.BALENA_TOKEN;
const fleetNames = process.argv.slice(2).filter(arg => !arg.startsWith('--')); // Read fleet names from command line
const createRollbackDelta = process.argv.includes('--create-rollback-delta'); // New flag

if (!balenaApiToken) {
    console.error('Env BALENA_TOKEN not set');
    process.exit(1);
}

if (fleetNames.length === 0) {
    console.error('FLEET names not provided');
    console.log('Usage: node script.js [--create-rollback-delta] <fleet_name1> <fleet_name2> ...');
    process.exit(1);
}

// Function to write data to the file and print to the console
const logAndWriteToFile = (filePath, fleetName, data) => {
    let prepend_str = `[${fleetName}] `;
    if (data === '') {
        prepend_str = ''; // If the data is an empty string, don't prepend anything
    }
    console.log(`${prepend_str}${data}`); // Print to console with fleet label if not empty
    fs.appendFileSync(filePath, `${data}\n`); // Write to file without label
};

// Create a rollback delta between the latest release and its immediate predecessor
async function calculateRollbackDelta(fleetName, fleetId, latestRelease, outputFilePath) {
    try {
        // Get the previous release
        const releases = await retryOperation(
            async () => await balena.models.release.getAllByApplication(fleetId, { 
                $select: ['id', 'revision', 'semver'], 
                $filter: { status: 'success' }, 
                $orderby: { created_at: 'desc' } 
            })
        );
        
        if (releases.length > 1) {
            const previousRelease = releases[1]; // Second most recent release
            console.log(`[${fleetName}] Calculating rollback delta from latest (${latestRelease.id}) to previous (${previousRelease.id})`);
            
            try {
                const rollbackUpdateInfo = await retryOperation(async () => {
                    return await getUpdateInfo(latestRelease.id, previousRelease.id);
                });
                console.log(`[${fleetName}] Rollback delta info:`, rollbackUpdateInfo);

                const rollbackDelta = await retryOperation(async () => {
                    return await prepareUpdate(latestRelease.id, previousRelease.id, { wait: true });
                });
                
                const rollbackDeltaSize = (rollbackDelta.estimated_total_payload_size / (1024 * 1024)).toFixed(2);
                logAndWriteToFile(outputFilePath, fleetName, `Rollback delta size from ${getRevision(latestRelease)} to ${getRevision(previousRelease)} is ${rollbackDeltaSize} MB`);
                logAndWriteToFile(outputFilePath, fleetName, '');
            } catch (error) {
                console.error(`[${fleetName}] Error calculating rollback delta: ${error.message}`);
            }
        } else {
            console.log(`[${fleetName}] No previous release found for rollback delta calculation`);
        }
    } catch (error) {
        console.error(`[${fleetName}] Error fetching releases for rollback delta: ${error.message}`);
    }
}

// Main logic for each fleet
async function processFleet(fleetName) {
    const outputFileName = `${fleetName}.txt`;
    const outputFilePath = path.join(__dirname, outputFileName);

    try {
        // Authenticate with Balena API
        await retryOperation(
            async () => await balena.auth.loginWithToken(balenaApiToken)
        );

        // Get the fleet ID using the fleet name
        const fleetId = await getFleetIdByName(fleetName);
        if (!fleetId) {
            console.error(`[${fleetName}] Fleet ID not found for "${fleetName}"`);
            return;
        }
        console.log(`[${fleetName}] Fleet ID for "${fleetName}": ${fleetId}`);

        // Get the latest successful release of the fleet
        const latestRelease = await retryOperation(
            async () => await balena.models.release.getLatestByApplication(fleetId)
        );
        if (!latestRelease || latestRelease.length === 0) {
            console.error(`[${fleetName}] No successful releases found for the fleet.`);
            return;
        }
        // console.log(`[${fleetName}] Latest release: ${JSON.stringify(latestRelease)}`);

        const latestReleaseId = latestRelease.id;
        console.log(`[${fleetName}] Latest release: rev${latestRelease.revision} with id ${latestReleaseId}`);
        if (latestRelease.status !== 'success') {
            console.error(`[${fleetName}] Latest release is not successful`);
            return;
        }

        // Get devices and their current releases
        const devices = await retryOperation(
            async () => await balena.models.device.getAllByApplication(fleetId)
        );
        const activeDevices = devices.filter(device => device.is_active);
        // console.log(`[${fleetName}] Devices: ${JSON.stringify(activeDevices[8])}`);
        // for (const device of activeDevices) {
        //     console.log(`[${fleetName}] Device: ${device.device_name} ${JSON.stringify(device.is_running__release)}`);
        // }

        const releaseIds = activeDevices
            .map(device => device.is_running__release?.__id)
            .filter(Boolean);
        const uniqueReleaseIds = [...new Set(releaseIds)];
        const index = uniqueReleaseIds.indexOf(latestReleaseId);
        if (index > -1) {
            uniqueReleaseIds.splice(index, 1);
        }
        console.log(`[${fleetName}] Devices current release IDs (after filtering latest): ${JSON.stringify(uniqueReleaseIds)}`);

        if (uniqueReleaseIds.length === 0) {
            logAndWriteToFile(outputFilePath, fleetName, 'No releases to create deltas for');
            return;
        }

        // Fetch release revisions concurrently
        const releaseRevisions = new Map();
        await Promise.all(uniqueReleaseIds.map(async (releaseId) => {
            try {
                const release = await retryOperation(
                    async () => await balena.models.release.get(releaseId)
                );
                // console.log(release);
                releaseRevisions.set(releaseId, getRevision(release));
            } catch (error) {
                console.error(`[${fleetName}] Failed to fetch release with ID "${releaseId}" after retries: ${error.message}`);
                releaseRevisions.set(releaseId, null);
            }
        }));
        // Log the release revisions map
        // console.log('Release Revisions:', Object.fromEntries(releaseRevisions));

        const noDeltaReleases = [];
        // Concurrently check deltas for each release ID
        await Promise.all(uniqueReleaseIds.map(async (releaseId) => {
            try {
                const updateInfo = await retryOperation(async () => {
                    return await getUpdateInfo(releaseId, latestReleaseId);
                });
                console.log(`[${fleetName}] Checking delta from release ID: ${releaseId} to latest release ID: ${latestReleaseId}`);
                console.log(updateInfo);
            } catch (error) {
                console.error(`[${fleetName}] Error getting update info for release ID ${releaseId} after retries: ${error.message}`);
                noDeltaReleases.push(releaseId);
            }
        }));

        // Remove releases that don't have deltas
        for (const releaseId of noDeltaReleases) {
            const index = uniqueReleaseIds.indexOf(releaseId);
            if (index > -1) {
                uniqueReleaseIds.splice(index, 1);
            }
        }

        // Start rollback delta calculation in parallel if flag is set
        let rollbackDeltaPromise;
        if (createRollbackDelta) {
            rollbackDeltaPromise = calculateRollbackDelta(fleetName, fleetId, latestRelease, outputFilePath);
        }

        console.log(`[${fleetName}] Now we will prepare the delta updates...`);
        const tasks = uniqueReleaseIds.map(releaseId =>
            retryOperation(async () => {
                return await prepareUpdate(releaseId, latestReleaseId, { wait: true });
            })
        );

        // Wait for both regular deltas and rollback delta
        const [results] = await Promise.all([
            Promise.all(tasks.map(async (task) => {
                try {
                    return await task;
                } catch (error) {
                    console.error(`[${fleetName}] Error preparing update after retries: ${error.message}`);
                    return null;
                }
            })),
            rollbackDeltaPromise // This will be undefined if createRollbackDelta is false
        ].filter(Boolean)); // Filter out undefined rollbackDeltaPromise if not needed

        console.log(`[${fleetName}] Done with all!`);
        console.log(`[${fleetName}] Results: ${results}`);

        // Collect all delta sizes into an object
        const deltaData = {};
        for (const result of results) {
            if (!result) continue;
            let delta_size = result.estimated_total_payload_size;
            // Convert to MB
            delta_size = (delta_size / (1024 * 1024)).toFixed(2);
            // console.log(`[${fleetName}] DELTA_SIZE=${delta_size}`);
            let releaseId = result.originates_from__release.id;
            deltaData[releaseId] = { "delta_size": delta_size, "devices": [] };
        }
        for (const releaseId of noDeltaReleases) {
            deltaData[releaseId] = { "delta_size": null, "devices": [] };
        }

        // Group devices with their corresponding release IDs and deltas
        for (const device of activeDevices) {
            let deviceRelease = device.is_running__release.__id;
            if (deviceRelease in deltaData) {
                let device_name = device.device_name;
                // remove the 'kiwibot' part from the device name
                let device_name_short = device_name.replace('kiwibot', '');
                deltaData[deviceRelease]["devices"].push(device_name_short);
            }
        }

        // Print per release ID the devices to both file and console
        const latestRevision = getRevision(latestRelease);
        for (const releaseId in deltaData) {
            let devices = deltaData[releaseId]["devices"];
            let delta = deltaData[releaseId]["delta_size"];
            let revision = releaseRevisions.get(parseInt(releaseId));

            logAndWriteToFile(outputFilePath, fleetName, `Delta size for release ID ${releaseId} or ${revision} to ${latestRevision} is ${delta} MB`);
            logAndWriteToFile(outputFilePath, fleetName, `Devices with this delta: ${devices}`);

            if (delta == null) {
                logAndWriteToFile(outputFilePath, fleetName, `[WARNING]: These devices don't have a delta because probably they were moved from fleet. A FULL update is needed.`);
                // console.log(`[${fleetName}] DEVICES=${devices}`);
            }

            logAndWriteToFile(outputFilePath, fleetName, '');
        }

        console.log(`[${fleetName}] Output written to ${outputFilePath}`);
    } catch (error) {
        console.error(`[${fleetName}] Error processing fleet "${fleetName}": ${error.message}`);
        return;
    }
}

// Process all fleets concurrently
(async () => {
    await Promise.all(fleetNames.map(fleetName => processFleet(fleetName)));
    console.log("All fleets processed successfully.");
})();
