/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
  API,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Categories,
  CharacteristicValue,
  CharacteristicSetCallback,
  CharacteristicChange,
  CharacteristicGetCallback,
  HAPStatus,
  Formats,
  Perms,
  Units,
} from 'homebridge';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { Action, Client, Command, Device, Execution, ExecutionState } from 'overkiz-client';
import { hostname } from 'os';
import { CharacteristicDefinition, HoldPosition, MoveToPosition, addCharacteristic, createServiceAccessoryInformation, createServiceWindowCovering } from './hapCustom.js';
import { NodeStorageManager } from 'node-persist-manager';
import { AnsiLogger, LogLevel, TimestampFormat } from 'node-ansi-logger';
import path from 'path';

export class SomfyTaHomaBridgePlatform implements DynamicPlatformPlugin {
  public readonly accessories: PlatformAccessory[] = [];

  // Logger
  log: AnsiLogger;

  // NodeStorageManager
  nodeStorageManager: NodeStorageManager;

  // TaHoma
  tahomaClient?: Client;
  private gatewayStatus?: { online: boolean; checkedAt: number };

  constructor(
    public readonly hbLog: Logger,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    // create AnsiLogger
    this.log = new AnsiLogger({
      logName: 'Somfy TaHoma Screen',
      logTimestampFormat: TimestampFormat.HOMEBRIDGE,
      logLevel: this.config.debug === true ? LogLevel.DEBUG : LogLevel.INFO,
    });

    // create NodeStorageManager
    this.nodeStorageManager = new NodeStorageManager({
      dir: path.join(this.api.user.storagePath(), 'homebridge-somfy-tahoma-screen'),
      logging: false,
    });

    if (!this.config.service || !this.config.username || !this.config.password) {
      this.log.error('No service or username or password provided for:', this.config.name);
      return;
    }
    this.log.info('Finished initializing platform:', this.config.name);

    // create TaHoma client
    this.tahomaClient = new Client(this.log, {
      service: this.config.service,
      user: this.config.username,
      password: this.config.password,
    });

    this.tahomaClient.on('connect', () => {
      this.log.info('TaHoma service connected');
    });

    this.tahomaClient.on('disconnect', () => {
      this.log.warn('TaHoma service disconnected');
    });

    this.api.on('didFinishLaunching', () => {
      this.log.debug('Executed didFinishLaunching callback');

      // this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.accessories);
      setTimeout(async () => {
        // this.accessories.splice(0);
        await this.discoverDevices();
      }, 1000);
    });
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.log.info('Loading accessory from cache:', accessory.displayName);

    this.accessories.push(accessory);
  }

  async discoverDevices() {
    const blindDevices: Device[] = [];

    // TaHoma
    if (!this.tahomaClient) {
      return;
    }
    let devices: Device[] = [];
    try {
      await this.tahomaClient.connect(this.config.username, this.config.password);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      this.log.info('Error connecting to TaHoma service:', error.response?.data);
      return;
    }
    try {
      devices = await this.tahomaClient.getDevices();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      this.log.info('Error discovering TaHoma devices:', error.response?.data);
      return;
    }

    this.log.info('TaHoma', devices.length, 'devices discovered');

    for (const device of devices) {
      this.log.debug(`Device: ${device.label}`);
      this.log.debug(`- uniqueName ${device.uniqueName}`);
      this.log.debug(`- uiClass ${device.definition.uiClass}`);
      this.log.debug(`- serial ${device.serialNumber}`);
      this.log.debug(`- deviceURL ${device.deviceURL}`);
      this.log.debug(`- commands: ${JSON.stringify(device.commands)}`);
      this.log.debug(`- states: ${JSON.stringify(device.states)}`);
      const supportedUniqueNames = [
        'Blind',
        'BlindRTSComponent',
        'ExteriorBlindRTSComponent',
        'ExteriorVenetianBlindRTSComponent',
        'Shutter',
        'RollerShutterRTSComponent',
        'HorizontalAwningRTSComponent',
        'PergolaHorizontalUnoIOComponent',
        'Awning',
        'TiltOnlyVenetianBlindRTSComponent',
      ];
      const supportedUiClasses = ['Screen', 'ExteriorScreen', 'Shutter', 'RollerShutter', 'VenetianBlind', 'ExteriorVenetianBlind', 'Awning', 'Pergola'];
      if (supportedUniqueNames.includes(device.uniqueName)) {
        blindDevices.push(device);
        this.log.debug(`- added with uniqueName`);
      } else if (supportedUiClasses.includes(device.definition.uiClass)) {
        blindDevices.push(device);
        this.log.debug(`- added with uiClass`);
      } else if (device.commands.includes('open') && device.commands.includes('close') && device.commands.includes('stop')) {
        blindDevices.push(device);
        this.log.debug(`- added with commands "open", "close" and "stop"`);
      } else if (device.commands.includes('rollOut') && device.commands.includes('rollUp') && device.commands.includes('stop')) {
        blindDevices.push(device);
        this.log.debug(`- added with commands "rollOut", "rollUp" and "stop"`);
      } else if (device.commands.includes('down') && device.commands.includes('up') && device.commands.includes('stop')) {
        blindDevices.push(device);
        this.log.debug(`- added with commands "down", "up" and "stop"`);
      }
    }
    this.log.info('TaHoma', blindDevices.length, 'screens discovered');
    for (const device of blindDevices) {
      this.log.debug(`Adding device: ${device.label} uniqueName ${device.uniqueName} uiClass ${device.definition.uiClass} serial ${device.serialNumber}`);
      const uuid = this.api.hap.uuid.generate(device.serialNumber + hostname);
      const existingAccessory = this.accessories.find((accessory) => accessory.UUID === uuid);

      if (existingAccessory) {
        this.log.info('Restoring existing accessory:', existingAccessory.displayName);

        await this.setupAccessory(existingAccessory, device);
      } else {
        this.log.info('Adding new accessory:', device.label);

        const accessory = new this.api.platformAccessory(device.label, uuid, Categories.WINDOW_COVERING);

        await this.setupAccessory(accessory, device);

        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }
  }

  // const api = typeof import('c:/Users/lligu/OneDrive/GitHub/homebridge-somfy-tahoma-screen/node_modules/hap-nodejs/dist/index');

  async setupAccessory(platformAccessory: PlatformAccessory, device: Device) {
    const Service = this.api.hap.Service;
    const Characteristic = this.api.hap.Characteristic;

    const TaHomaMyButton: CharacteristicDefinition = {
      UUID: '4F6B9801-0723-412F-8567-678605A29F52',
      props: {
        format: Formats.BOOL,
        perms: [Perms.PAIRED_READ, Perms.PAIRED_WRITE, Perms.EVENTS],
      },
      name: 'Remote [my]',
      value: false,
    };

    const TaHomaUpButton: CharacteristicDefinition = {
      UUID: '4F6B9802-0723-412F-8567-678605A29F52',
      props: {
        format: Formats.BOOL,
        perms: [Perms.PAIRED_READ, Perms.PAIRED_WRITE, Perms.EVENTS],
      },
      name: 'Remote [up]',
      value: false,
    };

    const TaHomaDownButton: CharacteristicDefinition = {
      UUID: '4F6B9803-0723-412F-8567-678605A29F52',
      props: {
        format: Formats.BOOL,
        perms: [Perms.PAIRED_READ, Perms.PAIRED_WRITE, Perms.EVENTS],
      },
      name: 'Remote [down]',
      value: false,
    };

    const TaHomaDuration: CharacteristicDefinition = {
      UUID: '4F6B9804-0723-412F-8567-678605A29F52',
      props: {
        format: Formats.UINT8,
        unit: Units.SECONDS,
        minValue: 1,
        maxValue: 60,
        minStep: 1,
        perms: [Perms.PAIRED_READ, Perms.PAIRED_WRITE, Perms.EVENTS],
      },
      name: 'Duration of movement',
      value: 26,
    };

    const TaHomaMyDuration: CharacteristicDefinition = {
      UUID: '4F6B9805-0723-412F-8567-678605A29F52',
      props: {
        format: Formats.UINT8,
        unit: Units.SECONDS,
        minValue: 1,
        maxValue: 60,
        minStep: 1,
        perms: [Perms.PAIRED_READ, Perms.PAIRED_WRITE, Perms.EVENTS],
      },
      name: 'Duration of [my] movement',
      value: 12,
    };

    const accessory = platformAccessory;

    const deviceStorage = await this.nodeStorageManager.createStorage(device.label);
    let windowCoveringCurrentPosition = await deviceStorage.get<number>('currentPosition', 100);
    let windowCoveringTargetPosition = await deviceStorage.get<number>('currentPosition', 100);
    createServiceAccessoryInformation(this.api, accessory, device.label, {
      manufacturer: 'Somfy-TaHoma',
      model: device.definition.uiClass,
      serialNumber: device.serialNumber + hostname,
    });
    createServiceWindowCovering(this.api, accessory, device.label, {
      currentPosition: windowCoveringCurrentPosition,
      targetPosition: windowCoveringTargetPosition,
      positionState: Characteristic.PositionState.STOPPED,
      obstructionDetected: false,
      holdPosition: false,
      statusActive: true,
      statusFault: Characteristic.StatusFault.NO_FAULT,
      primary: true,
      nodeStorage: deviceStorage,
      onChangeCurrentPosition: async (change: CharacteristicChange) => {
        windowCoveringCurrentPosition = change.newValue as number;
        await deviceStorage.set<number>('currentPosition', windowCoveringCurrentPosition);
        this.log.debug('onChangeCurrentPosition', device.label, change.reason, change.oldValue, change.newValue);
      },
      onGetCurrentPosition: (callback: CharacteristicGetCallback) => {
        this.log.debug('onGetCurrentPosition', device.label, windowCoveringCurrentPosition);
        callback(HAPStatus.SUCCESS, windowCoveringCurrentPosition);
      },
      onSetTargetPosition: async (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        const service = accessory.getService(Service.WindowCovering)!;
        const newTarget = value as number;
        const moving = service.getCharacteristic(Characteristic.PositionState).value !== Characteristic.PositionState.STOPPED;
        if (moving && newTarget === windowCoveringTargetPosition) {
          // Same target while already moving (e.g. a scene triggered twice): keep moving instead of stopping
          this.log.debug('onSetTargetPosition', device.label, 'already moving to', newTarget, '- ignored');
          callback(HAPStatus.SUCCESS);
          return;
        }
        if ((await this.isGatewayOnline()) === false) {
          this.log.error(`Cannot move ${device.label}: the TaHoma box is offline (not connected to the Somfy cloud)`);
          service.updateCharacteristic(Characteristic.StatusFault, Characteristic.StatusFault.GENERAL_FAULT);
          callback(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
          return;
        }
        service.updateCharacteristic(Characteristic.StatusFault, Characteristic.StatusFault.NO_FAULT);
        const startPosition = service.getCharacteristic(Characteristic.CurrentPosition).value as number;
        this.log.debug('onSetTargetPosition', device.label, (windowCoveringTargetPosition = newTarget));
        try {
          MoveToPosition(
            this.api,
            service,
            windowCoveringTargetPosition,
            await deviceStorage.get<number>('TaHomaDuration', 26),
            async (command) =>
              await this.sendCommand(command, device, true, () => {
                // The command never reached the screen: stop the simulated movement and restore the real position
                service.updateCharacteristic(Characteristic.PositionState, Characteristic.PositionState.STOPPED);
                service.updateCharacteristic(Characteristic.CurrentPosition, startPosition);
                service.updateCharacteristic(Characteristic.TargetPosition, startPosition);
                service.updateCharacteristic(Characteristic.StatusFault, Characteristic.StatusFault.GENERAL_FAULT);
                windowCoveringTargetPosition = startPosition;
              }),
          );
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (error) {
          this.log.error('Error setting target position');
        }
        callback(HAPStatus.SUCCESS);
      },
      onSetHoldPosition: (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        this.log.debug('onSetHoldPosition', device.label);
        windowCoveringCurrentPosition = accessory.getService(Service.WindowCovering)!.getCharacteristic(Characteristic.CurrentPosition).value as number;
        try {
          HoldPosition(this.api, accessory.getService(Service.WindowCovering)!, windowCoveringCurrentPosition, async (command) => await this.sendCommand(command, device, true));
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
        } catch (error) {
          this.log.error('Error setting hold position');
        }
        callback(HAPStatus.SUCCESS);
      },
    });
    addCharacteristic(this.api, accessory, Service.WindowCovering, TaHomaUpButton, {
      value: false,
      onSet: (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        callback(HAPStatus.SUCCESS);
        if (value === true) {
          accessory.getService(Service.WindowCovering)?.setCharacteristic(Characteristic.TargetPosition, 100);
          accessory.getService(Service.WindowCovering)?.setCharacteristic('Remote [up]', false);
        }
      },
    });
    addCharacteristic(this.api, accessory, Service.WindowCovering, TaHomaMyButton, {
      value: false,
      onSet: (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        callback(HAPStatus.SUCCESS);
        if (value === true) {
          accessory.getService(Service.WindowCovering)?.setCharacteristic(Characteristic.TargetPosition, 50);
          accessory.getService(Service.WindowCovering)?.setCharacteristic('Remote [my]', false);
        }
      },
    });
    addCharacteristic(this.api, accessory, Service.WindowCovering, TaHomaDownButton, {
      value: false,
      onSet: (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        callback(HAPStatus.SUCCESS);
        if (value === true) {
          accessory.getService(Service.WindowCovering)?.setCharacteristic(Characteristic.TargetPosition, 0);
          accessory.getService(Service.WindowCovering)?.setCharacteristic('Remote [down]', false);
        }
      },
    });
    addCharacteristic(this.api, accessory, Service.WindowCovering, TaHomaMyDuration, {
      nodeStorage: deviceStorage,
      storageKey: 'TaHomaMyDuration',
      storageDefaultValue: 12,
      onSet: async (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        callback(HAPStatus.SUCCESS);
        await deviceStorage.set<number>('TaHomaMyDuration', value as number);
      },
    });
    addCharacteristic(this.api, accessory, Service.WindowCovering, TaHomaDuration, {
      nodeStorage: deviceStorage,
      storageKey: 'TaHomaDuration',
      storageDefaultValue: 26,
      onSet: async (value: CharacteristicValue, callback: CharacteristicSetCallback) => {
        callback(HAPStatus.SUCCESS);
        await deviceStorage.set<number>('TaHomaDuration', value as number);
      },
    });
    // logAccessory(accessory, this.log);

    // const windowCoveringHistory = new HapHistory(log, accessory, { enableAutopilot: true, enableConfigData: true, filePath: './persist' });
  }

  /**
   * Returns false when Somfy reports every TaHoma box as offline, true when one is online,
   * undefined when the status cannot be read (then the command is sent anyway).
   */
  async isGatewayOnline(): Promise<boolean | undefined> {
    if (!this.tahomaClient) return undefined;
    if (this.gatewayStatus && Date.now() - this.gatewayStatus.checkedAt < 30 * 1000) return this.gatewayStatus.online;
    try {
      const gateways = (await Promise.race([
        this.tahomaClient.getGateways(),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ])) as any[];
      if (!Array.isArray(gateways) || gateways.length === 0) return undefined;
      const online = gateways.some((gateway) => gateway.alive !== false && gateway.connectivity?.status !== 'DISCONNECTED');
      this.gatewayStatus = { online, checkedAt: Date.now() };
      if (!online) this.log.warn(`TaHoma box ${gateways.map((gateway) => gateway.gatewayId).join(', ')} is offline`);
      return online;
    } catch (error) {
      this.log.debug(`Cannot read the TaHoma box status: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
  }

  async sendCommand(command: string, device: Device, highPriority = false, onFailed?: () => void) {
    if (command === 'open' && !device.commands.includes('open') && device.commands.includes('rollOut')) command = 'rollOut';
    if (command === 'close' && !device.commands.includes('close') && device.commands.includes('rollUp')) command = 'rollUp';

    if (command === 'open' && !device.commands.includes('open') && device.commands.includes('up')) command = 'up';
    if (command === 'close' && !device.commands.includes('close') && device.commands.includes('down')) command = 'down';

    this.log.debug(`*Sending command ${command} highPriority ${highPriority} to ${device.label}`);
    let failed = false;
    const fail = (reason: string) => {
      if (failed) return;
      failed = true;
      this.gatewayStatus = undefined;
      this.log.error(`Command ${command} to ${device.label} failed: ${reason}`);
      onFailed?.();
    };
    try {
      const _command = new Command(command);
      const _action = new Action(device.deviceURL, [_command]);
      const _execution = new Execution('Sending ' + command, _action);
      // The Somfy cloud accepts the command first and reports the outcome later (e.g. FAILED / PEER_DOWN when the box is offline)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      _execution.on('update', (state: string, event: any) => {
        if (state === ExecutionState.FAILED) fail(event?.failureType ?? 'unknown failure');
        else this.log.debug(`Command ${command} to ${device.label}: ${state}`);
      });
      if (!this.tahomaClient) {
        fail('TaHoma client not initialized');
        return;
      }
      await this.tahomaClient.execute(highPriority ? 'apply/highPriority' : 'apply', _execution);
    } catch (error) {
      fail(`${error instanceof Error ? error.message : error}`);
    }
  }
}
