# Belladonna

A self-hosted SSH honeypot.

Uses Cowrie to set up a fake SSH server, with a real-looking shell, and records any commands and other activity.

Also provides a secured Grafana dashboard and Discord webhook to view data, which gets scraped from Cowrie's logs using custom Python scripts.

## Getting started

You'll need **Docker Compose** and **an open, unoccupied SSH port (22)**. Move your real SSH to a higher port, and set up your firewall properly for extra security.

Run `setup.sh` to generate random passwords and download free, open-source GeoIP maps. Can be run again to redownload newer versions of those maps.

If you want to use a Discord webhook, fill out the `DISCORD_WEBHOOK_URL` variable in the `.env` file.

Finally, run `docker compose up -d` to boot up the entire service.

Now, you can access the Grafana dashboard from http://172.31.50.10:3000. Log in with `admin` and the password from `.env`.
