const { balena, retryOperation, getFleetIdByName, getRevision } = require('./shared_utils');

const balenaApiToken = process.env.BALENA_TOKEN;
const fleetNames = process.argv.slice(2).filter(arg => !arg.startsWith('--')); // Read fleet names from command line
const dryRun = process.argv.includes('--dry-run'); // Flag to simulate without making changes

if (!balenaApiToken) {
    console.error('Env BALENA_TOKEN not set');
    process.exit(1);
}

if (fleetNames.length === 0) {
    console.error('FLEET names not provided');
    console.log('Usage: node update_release_version.js [--dry-run] <fleet_name1> <fleet_name2> ...');
    process.exit(1);
}

// Function to parse version string and extract components
function parseVersion(versionStr) {
    // Handle both formats: "x.y.z+revW" and "x.y.z"
    const match = versionStr.match(/^(\d+)\.(\d+)\.(\d+)(?:\+rev(\d+))?$/);
    if (!match) {
        return null;
    }
    
    return {
        major: parseInt(match[1]),
        minor: parseInt(match[2]),
        patch: parseInt(match[3]),
        revision: match[4] ? parseInt(match[4]) : 0
    };
}

// Function to check if version follows convention and calculate next version if needed
function checkAndCalculateVersion(currentVersion, previousVersion) {
    const current = parseVersion(currentVersion);
    const previous = parseVersion(previousVersion);
    
    if (!current) {
        console.log(`Current version "${currentVersion}" doesn't follow the x.y.z+revW convention`);
        return null;
    }
    
    if (!previous) {
        console.log(`Previous version "${previousVersion}" doesn't follow the x.y.z+revW convention`);
        return null;
    }
    
    // Check if current version follows the convention by comparing with previous
    const followsConvention = (
        current.major === previous.major &&
        current.minor === previous.minor &&
        current.patch === previous.patch + 1 &&
        current.revision === previous.revision + 1
    );
    
    if (followsConvention) {
        console.log(`Version "${currentVersion}" follows the convention correctly`);
        return null;
    }
    
    // Calculate the correct next version
    const nextVersion = {
        major: previous.major,
        minor: previous.minor,
        patch: previous.patch + 1,
        revision: previous.revision + 1
    };
    
    const nextVersionStr = `${nextVersion.major}.${nextVersion.minor}.${nextVersion.patch}+rev${nextVersion.revision}`;
    
    console.log(`Version "${currentVersion}" doesn't follow the convention`);
    console.log(`Expected next version: ${nextVersionStr}`);
    console.log(`Current version should be: ${nextVersionStr}`);
    
    return {
        current: current,
        expected: nextVersion,
        expectedStr: nextVersionStr
    };
}

// Function to update release version in Balena
async function updateReleaseVersion(fleetName, releaseId, newSemver, newRevision) {
    try {
        if (dryRun) {
            console.log(`[${fleetName}] DRY RUN: Would update release ${releaseId} to semver: ${newSemver}, revision: ${newRevision}`);
            return true;
        }
        
        console.log(`[${fleetName}] Updating release ${releaseId} to semver: ${newSemver}, revision: ${newRevision}`);
        
        // Update the release with new semver and revision using direct API call
        const response = await retryOperation(
            async () => await fetch(`https://api.balena-cloud.com/v6/release(${releaseId})`, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${balenaApiToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    semver: newSemver,
                    revision: newRevision
                })
            })
        );
        
        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`HTTP ${response.status}: ${errorText}`);
        }
        
        console.log(`[${fleetName}] Successfully updated release ${releaseId}`);
        return true;
        
    } catch (error) {
        console.error(`[${fleetName}] Error updating release ${releaseId}: ${error.message}`);
        return false;
    }
}

// Main logic for each fleet
async function processFleet(fleetName) {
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

        // Get the latest successful releases
        const releases = await retryOperation(
            async () => await balena.models.release.getAllByApplication(fleetId, { 
                $select: ['id', 'revision', 'semver', 'status'], 
                $filter: { status: 'success' }, 
                $orderby: { created_at: 'desc' } 
            })
        );
        
        if (releases.length === 0) {
            console.log(`[${fleetName}] No successful releases found for the fleet.`);
            return;
        }
        
        if (releases.length === 1) {
            console.log(`[${fleetName}] Only one release found. Cannot determine convention.`);
            return;
        }
        
        const latestRelease = releases[0];
        const previousRelease = releases[1];
        
        const latestVersion = getRevision(latestRelease);
        const previousVersion = getRevision(previousRelease);
        
        console.log(`[${fleetName}] Latest release: ${latestVersion} (ID: ${latestRelease.id})`);
        console.log(`[${fleetName}] Previous release: ${previousVersion} (ID: ${previousRelease.id})`);
        
        const versionCheck = checkAndCalculateVersion(latestVersion, previousVersion);
        
        if (versionCheck) {
            const newSemver = `${versionCheck.expected.major}.${versionCheck.expected.minor}.${versionCheck.expected.patch}`;
            const newRevision = versionCheck.expected.revision;
            
            console.log(`[${fleetName}] Updating release version from ${latestVersion} to ${versionCheck.expectedStr}`);
            const success = await updateReleaseVersion(fleetName, latestRelease.id, newSemver, newRevision);
            
            if (success) {
                console.log(`[${fleetName}] Release version updated successfully to ${versionCheck.expectedStr}`);
            } else {
                console.log(`[${fleetName}] Failed to update release version`);
            }
        } else {
            console.log(`[${fleetName}] Version convention is correct or cannot be determined`);
        }
        
        console.log(`[${fleetName}] ---`);
        
    } catch (error) {
        console.error(`[${fleetName}] Error processing fleet "${fleetName}": ${error.message}`);
        return;
    }
}

// Process all fleets concurrently
(async () => {
    if (dryRun) {
        console.log("DRY RUN MODE: No changes will be made");
    }
    
    await Promise.all(fleetNames.map(fleetName => processFleet(fleetName)));
    console.log("All fleets processed successfully.");
})(); 