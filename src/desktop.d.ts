interface DesktopHosting {
  host(): Promise<{ port: number; addresses: string[] }>;
  stop(): Promise<void>;
}
interface Window { flightSimHosting?: DesktopHosting }
