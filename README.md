# Belladonna

A self-hosted SSH honeypot. Uses Cowrie to set up a fake SSH server, with a real-looking shell, and records any commands and other activity.

> [!CAUTION]
> Hosting this project on your machine is extremely dangerous. The recommended setup is a throwaway virtual machine with a sufficiently secured network access.

## Getting started

You'll need **Docker Compose** and **an open, unoccupied SSH port (22)**. Move your real SSH to a higher port, and set up your firewall properly for extra security. (for example, blocking any outbound network access from Docker is a good idea)

Run `setup.sh` to generate random passwords and download free, open-source GeoIP maps. Can be run again to redownload newer versions of those maps.

Finally, run `docker compose up -d` to boot up the entire service.
